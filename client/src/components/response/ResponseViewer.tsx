import { copyText } from '../../utils/clipboard';
import { useNotSent, staleLabel } from '../../utils/notSent';
import { Tabs } from '../ui/Tabs';
import { queryJsonPath, isMultiPath } from '../../utils/jsonPath';
import { filterXml, parseXmlDocument } from '../../utils/xmlPath';
import { XPathFilter } from './XPathFilter';
import { useMonacoTheme } from '../../utils/useMonacoTheme';
import React, { useState, useMemo, useEffect, useReducer } from 'react';
import { formatShortcut } from '../../utils/shortcuts';
import { MAX_RESPONSE_BYTES } from '../../transport/browser';
import { useRequestStore } from '../../store/requestStore';
import { useElapsed, formatElapsed } from '../../hooks/useElapsed';
import { useCookieStore } from '../../store/cookieStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useToastStore } from '../../store/toastStore';
import { useScriptHostStore } from '../../store/scriptHostStore';
import type { CookieItem } from '../../store/cookieStore';
import Editor from '../common/LazyEditor';
import { Download, Loader2, Search, Cookie, Copy, Check, WrapText, ChevronDown, Info, FileCheck2, Bookmark, X, FlaskConical, TriangleAlert, ListPlus } from 'lucide-react';
import { useAddTest, EmptyTests } from './AddTest';
import { CookieManagerModal } from '../common/CookieManagerModal';
import { useExtensionStore } from '../../store/extensionStore';
import { isExtensionInstalled } from '../../transport/extension';
import { formatXml, soapFaultSummary } from '../../validation/soap';
import { useValidationStore, responseChipOf } from '../../validation/store';
import { responseEditor } from '../../validation/editorBridge';
import { runResponseValidation } from '../../validation/run';
import { responseExtension } from '../../utils/requestPayload';
import { ValidationPanel, ValidateResponsesSelect } from '../request/ValidationPanel';
import { useSampleStore, sampleAsResponse } from '../../store/sampleStore';
import { WsseFaultHint, WsseSentButton } from '../request/Wsse';
import { SnapshotDialog } from './SnapshotDialog';
import { SavedResponsesPanel } from './SnapshotView';
import { useSnapshotStore } from '../../store/snapshotStore';
import { useCanEdit } from '../collection/CollectionExplorer';
import { useCollectionSchemas, notInWsdl } from '../collection/SoapOperationPicker';
import { DEFAULT_SHORTCUTS, matchesShortcut } from '../../utils/shortcuts';
import type { ResponseData } from '../../store/requestStore';
import type { ValidationIssue } from '../../validation/soap';
import { visualizerDoc } from '../../utils/visualizerDoc';
import { KafkaMessageTab, KafkaNotSent, KafkaWaitStrip, hasKafkaTab, useTabWait, useWaitTests } from './KafkaWait';

const CHIP_TONE: Record<string, string> = {
  success: 'bg-success-subtle text-success', danger: 'bg-danger-subtle text-danger', warning: 'bg-warning-subtle text-warning',
  info: 'bg-info-subtle text-info', neutral: 'bg-hover text-text-muted',
};

type TabType = 'body' | 'saved' | 'cookies' | 'headers' | 'test_results' | 'visualizer' | 'kafka';
// No 'visualize' mode: it only ever printed "not implemented". The real
// visualizer (pm.visualizer.set) has its own response tab.
type BodyMode = 'pretty' | 'raw' | 'preview';
type FormatType = 'JSON' | 'XML' | 'HTML' | 'Text' | 'Auto';


/** Over this a body is not rendered: it is downloaded as a file instead. */
const AUTO_DOWNLOAD_BYTES = 5 * 1024 * 1024;
// Outside the component, so switching tabs does not download the same response again.
const autoDownloaded = new WeakSet<object>();
// Responses saved under their request: the button says "Response saved" until the next Send brings a new response.
const savedResponses = new WeakSet<object>();

/** The text of describeNetworkError (UrlBar): cause, advice, the https mixed-content note (optional), then "Why?" paragraphs. */
function NetworkErrorPanel({ body, canRetry }: { body: string; canRetry: boolean }) {
  const [first, ...paragraphs] = body.split('\n\n');
  const buttons = (
    <div className="flex flex-wrap gap-2">
      {/* The URL bar owns sending: press its Send button, so both behave the same. */}
      {canRetry && <button type="button" data-testid="network-error-retry" onClick={() => document.querySelector<HTMLElement>('[data-testid="request-send-btn"]')?.click()}
        className="px-4 py-1.5 rounded-md bg-primary-strong hover:bg-primary-strong-hover text-white font-medium pointer-coarse:min-h-11">Try again</button>}
      <button type="button" data-testid="network-error-copy" onClick={() => { void copyText(body).then((ok) => { if (ok) useToastStore.getState().addToast('success', 'Error details copied'); }); }}
        className="px-4 py-1.5 rounded-md border border-border hover:bg-hover pointer-coarse:min-h-11">Copy details</button>
    </div>
  );
  if (first.startsWith('Blocked by CORS')) {
    const url = first.replace(/^Blocked by CORS: /, '');
    return (
      <div data-testid="network-error" className="h-full overflow-auto p-4 text-sm text-text">
        <div className="max-w-2xl flex flex-col gap-3">
          <h3 className="text-lg font-semibold">Blocked by CORS</h3>
          <div dir="ltr" className="font-mono text-xs bg-surface border border-border rounded px-2 py-1.5 [overflow-wrap:anywhere]">{url}</div>
          {paragraphs.map((p, i) => <p key={i} className={`whitespace-pre-line [overflow-wrap:anywhere] ${i === 0 ? 'font-semibold' : 'text-text-muted'}`}>{p}</p>)}
          {/* Every blocked Send, also after the dialog and the banner were dismissed. */}
          {!(window as any).electron && !isExtensionInstalled() && (
            <button type="button" data-testid="network-error-get-extension" onClick={() => useExtensionStore.getState().setShowDownloadModal(true)}
              className="self-start px-4 py-1.5 rounded-md border border-border hover:bg-hover font-medium pointer-coarse:min-h-11">Get the extension</button>
          )}
          {buttons}
        </div>
      </div>
    );
  }
  // Cause first (host and port), then the advice. The mixed-content note shows only on an https app; the rest is under "Why?".
  const [advice, ...rest] = paragraphs;
  const mixed = rest.find((p) => p.startsWith('This app runs on https'));
  const why = rest.filter((p) => p !== mixed).join('\n\n');
  return (
    <div data-testid="network-error" className="h-full overflow-auto p-4 text-sm text-text">
      <div className="max-w-2xl flex flex-col gap-3">
        <h3 data-testid="net-cause" className="text-lg font-semibold [overflow-wrap:anywhere]">{first}</h3>
        {advice && <p className="text-text-muted">{advice}</p>}
        {mixed && <p data-testid="net-mixed" className="text-warning">{mixed}</p>}
        {why && (
          <details data-testid="net-why" className="text-text-muted">
            <summary className="cursor-pointer hover:text-text">Why?</summary>
            <p className="whitespace-pre-line mt-2 [overflow-wrap:anywhere]">{why}</p>
          </details>
        )}
        {buttons}
      </div>
    </div>
  );
}

/** The response pane while a request is waiting for its answer: after 1 s a counter and Cancel, after 10 s a slow note. */
function SendingPane({ tabId }: { tabId: string }) {
  const since = useRequestStore((st) => st.sendingSince[tabId]);
  const timeout = useSettingsStore((st) => st.settings.timeout);
  const ms = useElapsed(since);
  // A script's call to a host outside the list is waiting for the user's answer (ScriptHostPrompt), not for the server.
  const awaiting = useScriptHostStore((st) => st.questions[0]);
  const awaitingApproval = !!awaiting;
  const shown = ms >= 1000;
  const kafkaWait = useTabWait(tabId, null, true);
  return (
    <div data-testid="response-sending" className="flex-1 flex flex-col items-center justify-center gap-2 bg-background h-full text-text-muted p-4 text-center">
      {kafkaWait && <KafkaWaitStrip wait={kafkaWait} />}
      <div role="status" className="flex flex-col items-center gap-2">
        <Loader2 className="w-6 h-6 animate-spin" aria-hidden="true" />
        {awaitingApproval
          ? <span data-testid="script-waiting" className="text-sm break-all">{awaiting.source?.phase === 'test' ? 'Running tests' : 'Running pre-request script'}: waiting for you to allow or block {awaiting.host}</span>
          : <>
              <span className="text-sm">Sending…</span>
              {ms >= 10000 && <span data-testid="response-sending-slow" className="text-sm">Still waiting for the server to answer.</span>}
            </>}
      </div>
      {shown && (
        <>
          <span data-testid="response-sending-elapsed" role="timer" aria-label="Time waiting" className="text-xl font-semibold tabular-nums text-text">{formatElapsed(ms)}</span>
          {timeout > 0 && <span data-testid="response-sending-timeout" className="text-xs">Stops after {formatElapsed(timeout)} (Request timeout in Settings)</span>}
          <button type="button" data-testid="response-sending-cancel" onClick={() => useRequestStore.getState().sendingTabs[tabId]?.abort()}
            className="mt-1 px-4 py-1.5 rounded-md border border-border text-sm text-text hover:bg-hover pointer-coarse:min-h-11 outline-none focus-visible:ring-2 focus-visible:ring-focus">Cancel request</button>
        </>
      )}
    </div>
  );
}

/**
 * The response pane. With `snapshot`, it shows a saved response read-only (no save, no sample);
 * `schema` is then the WSDL link of the request the snapshot belongs to.
 * `collapsed` (desktop, nothing to show yet) draws one line; `onExpandSaved` asks for the room the saved list needs.
 */
export const ResponseViewer: React.FC<{ snapshot?: { id: string; response: ResponseData; schema?: { id: string; operation: string } }; collapsed?: boolean; onExpandSaved?: () => void }> = ({ snapshot, collapsed, onExpandSaved }) => {
  const store = useRequestStore();
  const isLoading = snapshot ? false : !!store.sendingTabs[store.activeTabId ?? ''];
  const activeRequest = snapshot ? null : store.activeRequest;
  const tabId = activeRequest?.tabId ?? '';
  const sampleState = useSampleStore((s) => (tabId ? s.byTab[tabId] : undefined));
  const sample = !snapshot ? sampleState?.sample : undefined;
  const activeResponse: ResponseData | null = useMemo(() => (snapshot ? snapshot.response : sample ? sampleAsResponse(sample) : store.activeResponse), [snapshot, sample, store.activeResponse]);
  const link: { id: string; operation: string } | undefined = snapshot ? snapshot.schema : (activeRequest?.settings as any)?.schema;
  // UX P2-11: an operation no longer in the WSDL has no output to build a sample from.
  const linkGone = useCollectionSchemas((st) => (link ? notInWsdl(st.opKeys[link.id], link.operation) : null));
  const vKey = snapshot ? `snap:${snapshot.id}` : sample ? `sample:${tabId}` : `resp:${tabId}`;
  const validation = useValidationStore((s) => s.byTab[vKey]);
  const canEdit = useCanEdit();
  const [snapshotOpen, setSnapshotOpen] = useState(false);
  const [editorMounted, setEditorMounted] = useState(0);
  const { cookies } = useCookieStore();
  const monacoTheme = useMonacoTheme();
  
  const [activeTab, setActiveTab] = useState<TabType>('body');
  const [chosenMode, setBodyMode] = useState<BodyMode>('pretty');
  const [format, setFormat] = useState<FormatType>('Auto');
  const [jsonFilter, setJsonFilter] = useState('');
  // Its own value: a JSON path is never run on XML, and the other way around.
  const [xmlFilter, setXmlFilter] = useState('');
  const [headerFilter, setHeaderFilter] = useState('');
  const [isCookieModalOpen, setIsCookieModalOpen] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  const [wordWrap, setWordWrap] = useState<boolean>(false);

  const requestDomain = useMemo(() => {
    try {
      if (!activeRequest?.url) return '';
      return new URL(activeRequest.url).hostname;
    } catch {
      return '';
    }
  }, [activeRequest?.url]);

  const currentDomainCookies = useMemo(() => {
    if (!requestDomain) return cookies;
    return cookies.filter(c => requestDomain === c.domain || requestDomain.endsWith('.' + c.domain));
  }, [cookies, requestDomain]);

  const { status, statusText, headers, body, responseTime, size, oversized } = activeResponse || {};
  const kafkaWait = useTabWait(snapshot || sample ? '' : tabId, activeResponse, isLoading);
  const testResults = useWaitTests(activeResponse?.testResults, kafkaWait);
  // A blocked Send left this response on screen: it is not the answer to that Send.
  const staleOf = useNotSent((s) => s.stale[activeRequest?.tabId ?? '']);
  const stale = !snapshot && !sample && !!activeResponse && staleOf === activeResponse;
  // A Kafka message that was not checked (or is still awaited) neither passes nor fails.
  const checkedTests = testResults?.filter((t) => !t.skipped && !t.pending).length ?? 0;
  const failedTests = testResults?.filter((t) => !t.passed && !t.skipped && !t.pending).length ?? 0;
  // The calls of the last Send that were blocked; a saved response or a sample ran no script now.
  const scriptBlocked = useScriptHostStore((s) => !snapshot && !sample && !!s.blocked[tabId]?.length);
  // oversized.state is mutated by the transport, so re-render when it changes.
  const [, refresh] = useReducer((n: number) => n + 1, 0);

  const displayCookies = useMemo(() => {
    let cookiesToDisplay = [...currentDomainCookies];
    const setCookieHeader = headers?.['set-cookie'] || headers?.['Set-Cookie'];
    if (setCookieHeader) {
      const setCookies = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
      setCookies.forEach((headerStr) => {
        const parts = headerStr.split(';').map((p: string) => p.trim());
        if (parts.length === 0) return;
        const nameValue = parts[0];
        const [name, ...valueParts] = nameValue.split('=');
        const value = valueParts.join('=');
        
        let domain = requestDomain;
        let path = '/';
        let expires = '';
        let httpOnly = false;
        let secure = false;
        let removed = false;

        parts.slice(1).forEach((part: string) => {
          const lower = part.toLowerCase();
          if (lower.startsWith('domain=')) domain = part.substring(7).replace(/^\./, '').toLowerCase();
          else if (lower.startsWith('path=')) path = part.substring(5);
          else if (lower.startsWith('expires=')) expires = part.substring(8);
          else if (lower.startsWith('max-age=')) { expires = `Max-Age: ${part.substring(8)}`; if (parseInt(part.substring(8), 10) <= 0) removed = true; }
          else if (lower === 'httponly') httpOnly = true;
          else if (lower === 'secure') secure = true;
        });

        // Same identity as the jar (name+domain+path) so the tab stays in sync with it.
        if (!removed && expires && !expires.startsWith('Max-Age') && new Date(expires).getTime() <= Date.now()) removed = true;
        const exists = cookiesToDisplay.findIndex(c => c.name === name && c.domain === domain && (c.path || '/') === path);
        if (removed) {
          // Deleted by this response (Max-Age<=0 / past Expires): the jar drops it, so the tab must too.
          if (exists >= 0) cookiesToDisplay.splice(exists, 1);
          return;
        }
        const newC: CookieItem = { id: `res-${name}`, name, value, domain, path, expires, httpOnly, secure };
        if (exists >= 0) {
          cookiesToDisplay[exists] = newC;
        } else {
          cookiesToDisplay.push(newC);
        }
      });
    }
    return cookiesToDisplay;
  }, [currentDomainCookies, headers, requestDomain]);

  const getStatusColor = (status: number) => {
    if (statusText === 'Canceled') return 'bg-hover text-text-muted'; // the user's own choice, not an error
    if (status >= 200 && status < 300) return 'bg-success-subtle text-success';
    if (status >= 300 && status < 400) return 'bg-warning-subtle text-warning';
    if (status >= 500 || status === 0) return 'bg-danger-subtle text-danger';
    if (status >= 400) return 'bg-warning-subtle text-warning';
    return 'bg-hover text-text-muted';
  };

  const formatSize = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  // The request never got an answer: the body is our own explanation (UrlBar describeNetworkError), shown as text, not code.
  const networkError = !sample && status === 0 && statusText === 'Could not send';

  const contentType = (headers?.['content-type'] || headers?.['Content-Type'] || '').toLowerCase();
  const isHtml = contentType.includes('html') || (body && !activeResponse?.isBase64 && body.trim().startsWith('<!DOCTYPE html>'));
  const isJson = contentType.includes('json') || (body && !activeResponse?.isBase64 && (body.trim().startsWith('{') || body.trim().startsWith('[')));
  const isXml = contentType.includes('xml') || (body && !activeResponse?.isBase64 && body.trim().startsWith('<') && !isHtml);
  const isImage = contentType.includes('image/');
  const isPdf = contentType.includes('application/pdf');
  const previewable = !!(isHtml || isImage || isPdf);
  const bodyMode: BodyMode = chosenMode === 'preview' && !previewable ? 'pretty' : chosenMode;
  // A 204 and any other empty body (a big one has no text but a blob).
  const noBody = !body && !activeResponse?.blob && !oversized;

  const handleDownload = () => {
    if (!activeResponse) return;
    
    let blob: Blob;
    if (activeResponse.blob) {
      blob = activeResponse.blob;
    } else if (activeResponse.isBase64) {
      const byteCharacters = atob(activeResponse.body);
      const byteNumbers = new Array(byteCharacters.length);
      for (let i = 0; i < byteCharacters.length; i++) {
        byteNumbers[i] = byteCharacters.charCodeAt(i);
      }
      const byteArray = new Uint8Array(byteNumbers);
      blob = new Blob([byteArray], { type: contentType });
    } else {
      blob = new Blob([activeResponse.body], { type: contentType || 'text/plain' });
    }
    
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `response_${Date.now()}${responseExtension(contentType)}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const language = useMemo(() => {
    if (format !== 'Auto') {
      return format.toLowerCase();
    }
    if (isJson) return 'json';
    if (isHtml) return 'html';
    if (isXml) return 'xml';
    return 'text';
  }, [format, isJson, isHtml, isXml]);

  const notSavedMatch = /^\[Response body not saved to history: ([\d.]+) MB, over the 512 KB limit\]$/.exec(body || '');
  const isNotSavedToHistory = !!notSavedMatch;
  const notSavedSize = notSavedMatch?.[1];

  const isLargeResponse = !!size && size > AUTO_DOWNLOAD_BYTES;

  useEffect(() => {
    if (!isLargeResponse || !activeResponse || oversized || autoDownloaded.has(activeResponse)) return;
    autoDownloaded.add(activeResponse);
    handleDownload();
  }, [activeResponse, isLargeResponse, oversized]);

  const canFilterXml = !!isXml && !isJson && !isHtml && !isLargeResponse && (format === 'Auto' || format === 'XML');
  const xmlQuery = canFilterXml && bodyMode === 'pretty' ? xmlFilter.trim() : '';
  const xmlDocument = useMemo(() => (xmlQuery && body ? parseXmlDocument(body) : null), [!!xmlQuery, body]);
  const xmlResult = useMemo(() => (xmlDocument && xmlQuery ? filterXml(xmlDocument, xmlQuery) : null), [xmlDocument, xmlQuery]);
  // SOAP-FAULT-SUMMARY: a SOAP Fault gets a one-line summary above the body.
  const soapFault = useMemo(() => (isXml && !isLargeResponse && body ? soapFaultSummary(body) : null), [isXml, isLargeResponse, body]);
  const xmlNotWellFormed = !!xmlQuery && !!body && !xmlDocument;
  const xmlNoMatchHint = xmlResult?.kind === 'ok' && xmlResult.matches === 0 && Object.keys(xmlDocument!.namespaces).length > 0;

  const jsonResult = useMemo(() => {
    if (!jsonFilter.trim() || !body || isLargeResponse || !isJson || (format !== 'Auto' && format !== 'JSON')) return null;
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { return null; }
    try {
      const matches = queryJsonPath(parsed, jsonFilter);
      return matches.length ? { matches } : { message: `No match for path “${jsonFilter}”`, bad: false };
    } catch (e: any) {
      return { message: `Invalid JSON path “${jsonFilter}”: ${e.message}`, bad: true };
    }
  }, [body, isJson, jsonFilter, format, isLargeResponse]);

  const displayBody = useMemo(() => {
    if (!body) return '';
    if (bodyMode === 'raw') return body;
    // A large body is never rendered, so don't spend time parsing it.
    if (isLargeResponse) return '';

    if (isJson && (format === 'Auto' || format === 'JSON')) {
      try {
        let parsed = JSON.parse(body);
        // A bad path or no match keeps the whole response on screen; the message row says so.
        if (jsonResult?.matches) return JSON.stringify(isMultiPath(jsonFilter) ? jsonResult.matches : jsonResult.matches[0], null, 2);
        return JSON.stringify(parsed, null, 2);
      } catch {
        return body;
      }
    }

    if (isXml && (format === 'Auto' || format === 'XML')) {
      // An invalid expression or an unparseable body keeps the whole response on screen.
      return xmlResult?.kind === 'ok' ? xmlResult.text : formatXml(body);
    }
    
    if (isHtml && (format === 'Auto' || format === 'HTML')) {
      // HTML is structurally similar to XML, we can use the same formatter for basic indentation
      return formatXml(body);
    }

    return body;
  }, [body, bodyMode, isJson, isXml, jsonFilter, jsonResult, xmlResult, format, isLargeResponse]);

  const testReadOnly = snapshot ? 'saved' : sample ? 'sample' : null;
  const statusOnlyHint = !testReadOnly && !!status && <p className="text-sm mt-2 text-text-muted">You can still test the status: click {status} above.</p>;
  const addTest = useAddTest({
    response: activeResponse, readOnly: testReadOnly,
    shown: !oversized && !isLargeResponse && !isNotSavedToHistory && !noBody && !isImage && !isPdf && !isHtml,
    looks: { json: !!isJson, xml: !!isXml },
    filter: bodyMode === 'raw' ? {} : { json: jsonResult?.matches ? jsonFilter.trim() : undefined, xpath: xmlResult?.kind === 'ok' },
  });
  const addTestKeys = formatShortcut(useSettingsStore.getState().settings.shortcuts?.addTest || DEFAULT_SHORTCUTS.addTest);

  const canValidate = !!link && !!activeResponse && !networkError && !oversized && !isLargeResponse;
  const validate = (source: 'button' | 'shortcut' | 'silent' = 'button') => {
    if (!canValidate || !activeResponse) return;
    void runResponseValidation({ key: vKey, body: activeResponse.body, status: activeResponse.status, contentType, isBase64: activeResponse.isBase64, schema: link! },
      source === 'silent' ? { silent: true } : { source });
  };
  const canSnapshot = !snapshot && canEdit && !!activeRequest?._id && !!activeResponse && !networkError && !oversized && !isNotSavedToHistory && activeRequest?.tabType !== 'connection';
  const isSaved = !!activeResponse && savedResponses.has(activeResponse);
  // The Saved responses tab: on a stored request (not a saved response shown read-only, not a WebSocket tab).
  const savedFor = !snapshot && activeRequest?._id && (activeRequest.tabType ?? 'request') === 'request' ? activeRequest._id : null;
  const savedCount = useSnapshotStore((s) => (savedFor ? Object.values(s.byId).reduce((n, x) => n + (x.requestId === savedFor ? 1 : 0), 0) : 0));
  useEffect(() => { if ((activeTab === 'saved' && !savedFor) || (activeTab === 'kafka' && !hasKafkaTab(kafkaWait))) setActiveTab('body'); }, [activeTab, savedFor, kafkaWait]);
  // A new response (Send, another request tab) is shown on Body.
  const liveResponse = snapshot ? null : store.activeResponse;
  // A request that got no answer is explained on Body, so it is shown from any tab.
  useEffect(() => { if (liveResponse) setActiveTab((t) => (t === 'saved' || liveResponse.statusText === 'Could not send' ? 'body' : t)); }, [liveResponse]);
  const savedTab = {
    id: 'saved', testId: 'response-tab-saved',
    label: (
      <span className="inline-flex items-center gap-1.5">Saved responses
        {savedCount > 0
          ? <span data-testid="saved-responses-count" className="min-w-5 px-1.5 rounded-full bg-primary-strong text-white text-2xs font-semibold leading-4 tabular-nums text-center">{savedCount}</span>
          : <span data-testid="saved-responses-count" className="tabular-nums">(0)</span>}
      </span>
    ),
  };
  const savedPanel = savedFor ? <SavedResponsesPanel key={savedFor} requestId={savedFor} requestName={activeRequest?.name || 'this request'} /> : null;

  // A sample checks itself as soon as it is shown.
  useEffect(() => {
    if (sample && link) validate('silent');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sample]);

  // Markers go on the response editor only when it shows the view the issue lines refer to.
  useEffect(() => {
    if (!editorMounted) return;
    responseEditor.setTab(vKey);
    const r = validation?.result;
    if (r && !validation.running && activeTab === 'body' && bodyMode === (validation.view ?? 'raw') && xmlResult?.kind !== 'ok') responseEditor.apply(r.issues);
    else responseEditor.clear();
  }, [editorMounted, validation, bodyMode, displayBody, activeTab, vKey]);

  const jump = (it: ValidationIssue) => {
    if (it.where === 'Headers') { setActiveTab('headers'); return; }
    if (!it.line) return;
    setActiveTab('body');
    const view = validation?.view ?? 'raw';
    if (bodyMode !== view) setBodyMode(view);
    setTimeout(() => responseEditor.reveal(it.line!, it.column ?? 1), 50);
  };

  // Alt+Shift+R validates the response, Alt+Shift+S saves it to the request (both rebindable).
  useEffect(() => {
    if (snapshot) return;
    const onKey = (e: KeyboardEvent) => {
      const sc = useSettingsStore.getState().settings.shortcuts;
      if (canValidate && matchesShortcut(e, sc?.validateResponse || DEFAULT_SHORTCUTS.validateResponse)) { e.preventDefault(); validate('shortcut'); }
      else if (canSnapshot && !snapshotOpen && matchesShortcut(e, sc?.saveSnapshot || DEFAULT_SHORTCUTS.saveSnapshot)) { e.preventDefault(); setSnapshotOpen(true); }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  });
  const chip = responseChipOf(validation);

  if (isLoading) return <SendingPane tabId={store.activeTabId ?? ''} />;
  if (kafkaWait?.view.phase === 'connfail') return <KafkaNotSent wait={kafkaWait} />;

  if (!activeResponse) {
    const sendKeys = formatShortcut(useSettingsStore.getState().settings.shortcuts?.send || 'ctrl+enter');
    if (collapsed) {
      const barButton = 'inline-flex items-center gap-1.5 px-2 h-7 rounded text-xs whitespace-nowrap hover:bg-hover disabled:opacity-50';
      return (
        <div data-testid="response-empty-bar" className="flex-1 min-w-0 min-h-10 flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1 border-t border-l border-border bg-background text-sm">
          <span className="font-semibold text-text">Response</span>
          <span className="text-text-muted text-xs">Hit Send to get a response{sendKeys !== 'Not set' && <> · <kbd className="font-mono">{sendKeys}</kbd></>}</span>
          <span className="ml-auto flex flex-wrap items-center gap-2">
            {savedFor && savedCount > 0 && (
              <button type="button" data-testid="response-tab-saved" onClick={() => { setActiveTab('saved'); onExpandSaved?.(); }} className={`${barButton} text-text-muted hover:text-text`}>
                Saved responses <span className="tabular-nums">(<span data-testid="saved-responses-count">{savedCount}</span>)</span>
              </button>
            )}
            {link && !linkGone && (
              <button type="button" data-testid="response-sample-btn" title="Built from the WSDL; nothing is sent" disabled={sampleState?.loading}
                onClick={() => void useSampleStore.getState().show(tabId, link)} className={`${barButton} border border-dashed border-border`}>
                <FlaskConical size={14} aria-hidden="true" />{sampleState?.loading ? 'Building sample…' : 'Show a sample response'}
              </button>
            )}
          </span>
        </div>
      );
    }
    const empty = (
      <div className="flex-1 flex flex-col items-center justify-center gap-1 bg-background h-full">
        {activeRequest && (
          <>
            <p className="text-text-muted text-sm">Hit Send to get a response</p>
            {sendKeys !== 'Not set' && <p className="text-text-muted text-xs">
              <kbd className="font-mono">{sendKeys}</kbd> sends from anywhere in the request
            </p>}
            {link && !linkGone && (
              <div className="mt-4 flex flex-col items-center gap-1">
                <button type="button" data-testid="response-sample-btn" disabled={sampleState?.loading}
                  onClick={() => void useSampleStore.getState().show(tabId, link)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-dashed border-border text-sm hover:bg-hover disabled:opacity-50">
                  <FlaskConical size={14} aria-hidden="true" />{sampleState?.loading ? 'Building sample…' : 'Show a sample response'}
                </button>
                <p className="text-text-muted text-xs">Built from the WSDL; nothing is sent</p>
              </div>
            )}
          </>
        )}
      </div>
    );
    // Saved responses can be read before anything is sent.
    if (!savedFor || savedCount === 0) return empty;
    return (
      <div className="flex-1 min-w-0 flex flex-col h-full min-h-0 bg-background border-l border-border">
        <div className="border-b border-border text-sm px-2">
          <Tabs ariaLabel="Response sections" value={activeTab === 'saved' ? 'saved' : 'body'} onChange={(id) => setActiveTab(id as TabType)} className="min-w-0 max-w-full border-b-0"
            items={[{ id: 'body', testId: 'response-tab-body', label: 'Body' }, savedTab]} />
        </div>
        {activeTab === 'saved' ? <div className="flex-1 min-h-0 overflow-hidden">{savedPanel}</div> : empty}
      </div>
    );
  }

  return (
    <div className="flex-1 min-w-0 flex flex-col h-full bg-background border-l border-border">
      <div className="flex flex-wrap items-center justify-between gap-x-4 border-b border-border text-sm px-2">
        <Tabs ariaLabel="Response sections" value={activeTab} onChange={(id) => setActiveTab(id as TabType)} className="min-w-0 max-w-full border-b-0"
          items={(['body', 'saved', 'cookies', 'headers', 'test_results', 'kafka', 'visualizer'] as TabType[]).map((tab) => tab === 'saved' ? { ...savedTab, hidden: !savedFor } : ({
            id: tab,
            testId: `response-tab-${tab}`,
            hidden: (tab === 'visualizer' && !activeResponse.visualizerData) || (tab === 'kafka' && !hasKafkaTab(kafkaWait)),
            label: <span>{(tab[0].toUpperCase() + tab.slice(1)).replace('_', ' ')}{tab === 'headers' && headers && Object.keys(headers).length > 0 && ` (${Object.values(headers).reduce((n: number, v: any) => n + (Array.isArray(v) ? v.length : 1), 0)})`}{tab === 'test_results' && !!testResults?.length && (failedTests ? <span className="font-semibold text-danger"> (Failed {failedTests} of {checkedTests})</span> : ` (${checkedTests})`)}</span>,
          }))} />

        {/* The live response's status and actions belong to the other tabs, not to the saved ones. */}
        {activeTab !== 'saved' && <div data-testid="response-bar-actions" className="flex flex-wrap gap-x-3 gap-y-1 py-1 items-center text-xs min-w-0">
          {stale && <span data-testid="resp-stale" className="font-medium text-danger">{staleLabel(activeResponse!)}</span>}
          {sample ? (
            <span data-testid="response-status" title="A sample built from the WSDL, not a real response" className="inline-flex items-center rounded-full px-2 h-6 font-semibold tabular-nums border border-dashed border-border text-text-muted">
              Sample · {status}
            </span>
          ) : addTest.canTest ? (
            <button type="button" ref={addTest.statusRef} data-testid="response-status" aria-haspopup="menu" title="Add a test for the status"
              onClick={(e) => addTest.openStatus(e.currentTarget)} onContextMenu={(e) => { e.preventDefault(); addTest.openStatus(e.currentTarget); }}
              className={`inline-flex items-center gap-1 rounded-md px-2 h-6 pointer-coarse:min-h-8 max-sm:min-h-8 font-semibold tabular-nums hover:underline ${stale ? 'text-text-muted bg-surface' : getStatusColor(status || 0)}`}>
              {status} {statusText}<ChevronDown className="w-3 h-3" aria-hidden="true" />
            </button>
          ) : (
            <span data-testid="response-status" className={`inline-flex items-center rounded-md px-2 h-6 font-semibold tabular-nums ${stale ? 'text-text-muted bg-surface' : getStatusColor(status || 0)}`}>
              {status ? <>{status} {statusText}</> : statusText}
            </span>
          )}
          {chip && (
            <button type="button" data-testid="response-validation-chip" data-tone={chip.tone} onClick={() => useValidationStore.getState().set(vKey, { open: true })}
              className={`inline-flex items-center rounded-md px-2 h-6 font-medium ${CHIP_TONE[chip.tone]}`}>{chip.text}</button>
          )}
          {canValidate && (
            <button type="button" data-testid="response-validate-btn" onClick={() => validate('button')} disabled={validation?.running}
              title={`Validate the response against the WSDL (${formatShortcut(useSettingsStore.getState().settings.shortcuts?.validateResponse || DEFAULT_SHORTCUTS.validateResponse)})`}
              className="inline-flex items-center gap-1 px-1.5 h-6 rounded text-text-muted hover:text-text hover:bg-hover disabled:opacity-50">
              <FileCheck2 className="w-4 h-4" aria-hidden="true" /><span>Validate</span>
            </button>
          )}
          {canSnapshot && (
            <button type="button" data-testid="response-save-snapshot" data-saved={isSaved} onClick={() => setSnapshotOpen(true)}
              title={`${isSaved ? 'Saved in the Saved responses tab; click to save it again' : 'Save this response with the request'} (${formatShortcut(useSettingsStore.getState().settings.shortcuts?.saveSnapshot || DEFAULT_SHORTCUTS.saveSnapshot)})`}
              className={`inline-flex items-center gap-1 px-1.5 h-6 rounded whitespace-nowrap pointer-coarse:min-h-8 max-sm:min-h-8 ${isSaved ? 'bg-success-subtle text-success' : 'text-text-muted hover:text-text hover:bg-hover'}`}>
              {isSaved ? <Check className="w-4 h-4" aria-hidden="true" /> : <Bookmark className="w-4 h-4" aria-hidden="true" />}
              <span>{isSaved ? 'Response saved' : 'Save response'}</span>
            </button>
          )}
          {activeResponse?.fromHistory && (
            <span data-testid="response-from-history" title="Saved response; send the request to refresh" className="px-1.5 py-0.5 rounded bg-surface border border-border text-2xs text-text-muted">
              From history
            </span>
          )}
          {activeResponse?.viaProxy && (
            <span data-testid="response-via-proxy" title="This request was sent through the proxy" className="px-1.5 py-0.5 rounded bg-surface border border-border text-2xs text-text-muted">
              Proxy
            </span>
          )}
          {!networkError && !(status === 0 && !responseTime) && <span data-testid="response-meta" className="text-text-muted tabular-nums">
            {sample ? '—' : <>{responseTime}&nbsp;ms</>} · {oversized && !oversized.sizeKnown ? `over ${formatSize(MAX_RESPONSE_BYTES)}` : formatSize(size || 0)}
          </span>}
          {activeResponse?.wsse && <WsseSentButton sent={activeResponse.wsse} />}
          {!oversized && !networkError && <button
            onClick={handleDownload}
            className="flex items-center justify-center text-text-muted hover:text-text ml-2 py-1 rounded pointer-coarse:min-w-8 pointer-coarse:min-h-8 max-sm:min-w-8 max-sm:min-h-8"
            title="Download response"
            aria-label="Download response"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
          </button>}
        </div>}
      </div>

      {kafkaWait && <KafkaWaitStrip wait={kafkaWait} viewing={activeTab === 'kafka'} onView={() => setActiveTab('kafka')} />}

      {activeResponse?.sendWarning && (
        <div role="note" data-testid="response-send-warning" className={`flex items-center gap-2 px-3 py-1.5 border-b border-border text-xs ${activeResponse.sendWarningQuiet ? 'bg-surface text-text-muted' : 'bg-warning-subtle text-warning'}`}>
          {activeResponse.sendWarningQuiet ? <Info size={14} className="shrink-0" aria-hidden="true" /> : <TriangleAlert size={14} className="shrink-0" aria-hidden="true" />}<span className="min-w-0 break-words">{activeResponse.sendWarning}</span>
        </div>
      )}

      {activeResponse?.wsseHint && <WsseFaultHint hint={activeResponse.wsseHint} />}

      {sample && activeTab !== 'saved' && (
        <div role="note" data-testid="response-sample-banner" className="flex flex-wrap items-center gap-2 px-3 py-1.5 border-b border-border bg-surface text-xs">
          <FlaskConical size={14} className="text-text-muted" aria-hidden="true" />
          <span className="min-w-0">Sample response. Built from {sample.element ?? 'the WSDL'} in {sample.schemaName}; nothing is sent.</span>
          {validation?.result && !validation.running && !validation.result.valid && (
            <span data-testid="response-sample-invalid" className="min-w-0 text-warning">This sample does not pass its own schema check: some values must be filled in by hand.</span>
          )}
          {sample.variants.length > 1 && (
            <select data-testid="response-sample-variant" aria-label="Sample message" value={sampleState?.variant ?? 'output'}
              onChange={(e) => void useSampleStore.getState().show(tabId, link!, e.target.value)}
              className="bg-background border border-border rounded px-1.5 py-0.5">
              {sample.variants.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
            </select>
          )}
          <button type="button" data-testid="response-sample-close" aria-label="Close the sample" title="Back to the last response"
            onClick={() => { useSampleStore.getState().close(tabId); useValidationStore.getState().drop(`sample:${tabId}`); }}
            className="ml-auto p-1 rounded hover:bg-hover"><X size={14} aria-hidden="true" /></button>
        </div>
      )}

      {activeTab === 'body' && !isLargeResponse && !networkError && !noBody && (
        <div className="@container flex flex-wrap items-center justify-between gap-1.5 border-b border-border p-1.5 text-xs">
          <div className="flex space-x-1">
            {(['pretty', 'raw', 'preview'] as BodyMode[]).map((mode) => (
              <button
                key={mode}
                aria-pressed={bodyMode === mode}
                onClick={() => setBodyMode(mode)}
                disabled={mode === 'preview' && !previewable}
                title={mode === 'preview' && !previewable ? 'Preview works for HTML, images and PDF.' : undefined}
                className={`px-2 py-1 pointer-coarse:px-3 pointer-coarse:py-2 max-sm:px-3 max-sm:py-2 rounded transition capitalize disabled:opacity-40 disabled:pointer-events-auto disabled:cursor-not-allowed ${
                  bodyMode === mode
                    ? 'bg-border text-text font-medium'
                    : 'text-text-muted hover:bg-surface hover:text-text'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>
          {addTest.canTest && (
            <button type="button" data-testid="add-test-btn" aria-haspopup="menu" onClick={(e) => addTest.openButton(e.currentTarget)}
              title={`Test the value the cursor is on${addTestKeys === 'Not set' ? '' : ` (${addTestKeys})`}`}
              className="mr-auto inline-flex items-center gap-1 px-2 py-1 pointer-coarse:py-2 max-sm:py-2 rounded border border-border whitespace-nowrap text-text hover:bg-hover">
              <ListPlus className="w-4 h-4" aria-hidden="true" />Add test
            </button>
          )}

          <div className={`flex flex-wrap items-center gap-2 min-w-0 ${canFilterXml ? '@max-[560px]:w-full' : ''}`}>
            <div className="relative group flex items-center bg-surface rounded">
              <select
                aria-label="Response format"
                value={format}
                onChange={(e) => setFormat(e.target.value as FormatType)}
                className="appearance-none bg-transparent text-text pl-2 pr-6 py-1 pointer-coarse:py-2 max-sm:py-2 rounded cursor-pointer w-full"
              >
                <option value="Auto">Auto</option>
                <option value="JSON">JSON</option>
                <option value="XML">XML</option>
                <option value="HTML">HTML</option>
                <option value="Text">Text</option>
              </select>
              <ChevronDown className="w-3 h-3 absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none text-text-muted" aria-hidden="true" />
            </div>

            <button
              onClick={() => setWordWrap(!wordWrap)}
              aria-pressed={wordWrap}
              aria-label="Wrap lines"
              className={`p-1 pointer-coarse:p-2 max-sm:p-2 rounded transition ${
                wordWrap 
                  ? 'bg-border text-text' 
                  : 'text-text-muted hover:bg-surface'
              }`}
              title="Wrap lines"
            >
              <WrapText className="w-4 h-4" aria-hidden="true" />
            </button>

            <button
              onClick={async () => {
                if (!(await copyText(displayBody))) return;
                setIsCopied(true);
                setTimeout(() => setIsCopied(false), 2000);
              }}
              className="p-1 pointer-coarse:p-2 max-sm:p-2 text-text-muted hover:bg-surface rounded transition"
              title="Copy response"
              aria-label="Copy response"
            >
              {isCopied ? <Check className="w-4 h-4 text-get" aria-hidden="true" /> : <Copy className="w-4 h-4" aria-hidden="true" />}
              <span role="status" className="sr-only">{isCopied ? 'Copied' : ''}</span>
            </button>

            {isJson && (format === 'Auto' || format === 'JSON') && (
              <div className="flex items-center border border-border rounded px-1.5 py-0.5 pointer-coarse:min-h-8 max-sm:min-h-8 focus-within:border-focus">
                <Search className="w-3 h-3 text-text-muted mr-1" aria-hidden="true" />
                <input
                  type="text"
                  placeholder="Filter JSON, e.g. data.items[0].name"
                  aria-label="Filter JSON by path"
                  autoComplete="off"
                  spellCheck={false}
                  value={jsonFilter}
                  onChange={(e) => setJsonFilter(e.target.value)}
                  className="bg-transparent outline-none w-60 max-w-full min-w-0 text-text font-mono"
                />
              </div>
            )}

            {canFilterXml && (
              <>
                {xmlResult?.kind === 'ok' && !!xmlResult.matches && (
                  <span data-testid="xpath-matches" className="px-1.5 py-0.5 rounded bg-surface border border-border text-2xs text-text-muted tabular-nums whitespace-nowrap">
                    {xmlResult.matches === 1 ? '1 match' : `${xmlResult.matches} matches`}
                  </span>
                )}
                <XPathFilter value={xmlFilter} onChange={setXmlFilter} namespaces={() => (body ? parseXmlDocument(body)?.namespaces : undefined) ?? {}} />
              </>
            )}
          </div>
          {bodyMode !== 'raw' && jsonResult?.message && (
            <p data-testid="json-filter-message" aria-live="polite" className={`basis-full ${jsonResult.bad ? 'text-danger' : 'text-text-muted'}`}>{jsonResult.message}</p>
          )}
          {(xmlResult?.kind === 'invalid' || xmlNotWellFormed || xmlNoMatchHint) && (
            <p data-testid="xpath-message" aria-live="polite" className={`basis-full ${xmlNoMatchHint ? 'text-text-muted' : 'text-danger'}`}>
              {xmlNotWellFormed ? 'This response is not well-formed XML, so it cannot be filtered.'
                : xmlResult?.kind === 'invalid' ? 'Invalid XPath. Check brackets, quotes and namespace prefixes.'
                : "This response uses namespaces. Use a prefix from the ? list, or //*[local-name()='Name']."}
            </p>
          )}
        </div>
      )}

      {activeTab === 'body' && soapFault && !networkError && (
        <div role="note" data-testid="response-soap-fault" className="flex items-center gap-2 px-3 py-1.5 border-b border-border bg-danger-subtle text-danger text-xs">
          <TriangleAlert size={14} className="shrink-0" aria-hidden="true" /><span className="min-w-0 break-words font-medium">{soapFault}</span>
        </div>
      )}

      <div className="flex-1 overflow-auto bg-background relative">
        {activeTab === 'saved' && savedPanel}
        {activeTab === 'kafka' && kafkaWait && <KafkaMessageTab wait={kafkaWait} />}
        {activeTab === 'body' && (
          <div className={`h-full ${stale ? 'opacity-50' : ''}`} data-testid="response-body-viewer">
            {oversized ? (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-background text-text">
                <div role="alert" data-testid="oversized-response" className="bg-surface p-6 rounded-lg border border-border max-w-md text-center">
                  <h3 className="text-text font-semibold mb-2 text-lg">Response too large</h3>
                  {oversized.state === 'pending' || oversized.state === 'saving' ? (
                    <>
                      <p className="text-sm mb-4">
                        The response is <strong>{oversized.sizeKnown ? formatSize(size || 0) : `over ${formatSize(MAX_RESPONSE_BYTES)}`}</strong>,
                        more than the {formatSize(MAX_RESPONSE_BYTES)} reqSpace loads, so it is not shown.
                        {oversized.canSaveToFile ? ' Save it straight to disk, or discard it.' : ' This browser cannot stream it to disk (use Chrome, Edge or the desktop app); you can discard it.'}
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {oversized.canSaveToFile && (
                          <button
                            data-testid="oversized-save"
                            disabled={oversized.state === 'saving'}
                            onClick={() => { void oversized.saveToFile(`response_${Date.now()}`).finally(refresh); refresh(); }}
                            className="px-4 py-2 bg-primary-strong hover:opacity-90 text-white rounded text-sm font-medium transition-colors disabled:opacity-50"
                          >
                            {oversized.state === 'saving' ? 'Saving…' : 'Save to file'}
                          </button>
                        )}
                        <button
                          data-testid="oversized-discard"
                          disabled={oversized.state === 'saving'}
                          onClick={() => { oversized.discard(); refresh(); }}
                          className="px-4 py-2 border border-border hover:bg-hover rounded text-sm font-medium transition-colors disabled:opacity-50"
                        >
                          Discard
                        </button>
                      </div>
                      {statusOnlyHint}
                    </>
                  ) : (
                    <p data-testid="oversized-result" className="text-sm">
                      {oversized.state === 'saved' ? 'Saved to file.' : oversized.state === 'failed' ? 'Saving failed. Send the request again.' : 'Discarded. Send the request again to fetch it.'}
                    </p>
                  )}
                </div>
              </div>
            ) : isLargeResponse ? (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-background text-text">
                <div role="status" data-testid="large-response-saved" className="bg-surface p-6 rounded-lg border border-border max-w-md text-center">
                  <h3 className="text-text font-semibold mb-2 text-lg">Response downloaded as a file</h3>
                  <p className="text-sm">
                    The response is <strong>{formatSize(size || 0)}</strong>, over {formatSize(AUTO_DOWNLOAD_BYTES)}, so it was saved to your downloads instead of being shown.
                  </p>
                  {statusOnlyHint}
                </div>
              </div>
            ) : null}
            {oversized || isLargeResponse ? null : networkError ? (
              <NetworkErrorPanel body={body || ''} canRetry={!snapshot} />
            ) : noBody ? (
              <p data-testid="response-no-body" className="h-full flex items-center justify-center p-4 text-sm text-text-muted">No body</p>
            ) : isImage ? (
              <div className="w-full h-full flex items-center justify-center bg-surface p-4">
                <img src={`data:${contentType};base64,${activeResponse?.body}`} alt="Response" className="max-w-full max-h-full object-contain shadow-lg" />
              </div>
            ) : isPdf ? (
              <div className="w-full h-full">
                <object data={`data:application/pdf;base64,${activeResponse?.body}`} type="application/pdf" className="w-full h-full">
                  <p>PDF cannot be displayed. <button type="button" className="underline" onClick={handleDownload}>Download</button> instead.</p>
                </object>
              </div>
            ) : isNotSavedToHistory ? (
              <div className="w-full h-full flex items-center justify-center p-6">
                <div role="status" data-testid="history-body-not-saved" className="bg-surface p-5 rounded-lg border border-border max-w-md text-center">
                  <Info className="w-5 h-5 text-text-muted mx-auto mb-2" aria-hidden="true" />
                  <h3 className="text-text font-semibold mb-1">Too large to save{notSavedSize ? `: ${notSavedSize} MB` : ''}</h3>
                  <p className="text-sm text-text-muted text-pretty">
                    The response was over the 512&nbsp;KB history limit, so only its status, time, size and headers were kept. Send the request again to see the body.
                  </p>
                </div>
              </div>
            ) : bodyMode === 'preview' && isHtml ? (
              <iframe
                srcDoc={body}
                title="Response HTML preview"
                className="w-full h-full border-0 bg-white"
                sandbox=""
              />
            ) : (
              <Editor
                height="100%"
                language={bodyMode === 'raw' ? 'text' : language}
                value={displayBody}
                theme={monacoTheme}
                onMount={(ed: any, monaco: any) => { responseEditor.register(ed, monaco); responseEditor.setTab(vKey); addTest.onEditorMount(ed); setEditorMounted((n) => n + 1); }}
                options={{
                  readOnly: true,
                  // The "Add a test" menu (AddTest.tsx) takes its place, with Copy and Find in it.
                  contextmenu: !addTest.available,
                  // Monaco hides markers in a read-only editor by default ('editable'): validation issues must show.
                  renderValidationDecorations: 'on',
                  stickyScroll: { enabled: false },
                  minimap: { enabled: false },
                  wordWrap: wordWrap ? 'on' : 'off',
                  formatOnPaste: true,
                  scrollBeyondLastLine: false,
                  fontSize: 13,
                }}
              />
            )}
          </div>
        )}

        {activeTab === 'headers' && (
          <div className="flex flex-col h-full p-3">
            <div className="mb-3">
              <div className="flex items-center border border-border rounded px-2 py-1 w-64 text-sm bg-background focus-within:border-focus">
                <Search className="w-4 h-4 text-text-muted mr-2" aria-hidden="true" />
                <input
                  type="text"
                  placeholder="Search headers…"
                  aria-label="Search headers"
                  autoComplete="off"
                  spellCheck={false}
                  value={headerFilter}
                  onChange={(e) => setHeaderFilter(e.target.value)}
                  className="bg-transparent outline-none flex-1 text-text"
                />
              </div>
            </div>
            <div className="flex-1 overflow-auto border border-border rounded">
              <table className="w-full text-left text-sm whitespace-nowrap">
                <thead className="bg-surface sticky top-0 border-b border-border">
                  <tr>
                    <th className="px-4 py-1.5 font-medium text-text-muted border-r border-border w-1/3">Key</th>
                    <th className="px-4 py-1.5 font-medium text-text-muted">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {/* Repeated headers (e.g. several Set-Cookie) arrive as arrays: one row per value. */}
                  {(() => {
                    const q = headerFilter.toLowerCase();
                    const shown = Object.entries(headers || {})
                      .flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((val, i) => [k, String(val), `${k}#${i}`] as [string, string, string]))
                      .filter(([k, v]) => k.toLowerCase().includes(q) || v.toLowerCase().includes(q));
                    if (!shown.length) {
                      return (
                        <tr>
                          <td colSpan={2} className="px-4 py-6 text-center text-text-muted">{headerFilter ? `No headers match “${headerFilter}”.` : 'No headers'}</td>
                        </tr>
                      );
                    }
                    return shown.map(([key, value, rowKey]) => (
                      <tr key={rowKey} className="border-b border-border/60 hover:bg-surface">
                        <td className="px-4 py-1.5 font-mono text-xs text-text border-r border-border/60 align-top">{key}</td>
                        <td className="px-4 py-1.5 font-mono text-xs text-text-muted whitespace-pre-wrap break-all">{value}</td>
                      </tr>
                    ));
                  })()}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'cookies' && (
          <div className="flex flex-col h-full p-3">
            <div className="flex items-center justify-between mb-3">
              <span className="text-sm font-medium text-text">Cookies for this domain</span>
              <button
                onClick={() => setIsCookieModalOpen(true)}
                className="text-xs px-2 py-1 bg-surface hover:bg-border text-text rounded font-medium transition flex items-center gap-1.5"
              >
                <Cookie size={12} aria-hidden="true" />
                <span>Open Cookies</span>
              </button>
            </div>
            <div className="flex-1 overflow-auto border border-border rounded">
              <table className="w-full text-left text-xs whitespace-nowrap">
                <thead className="bg-surface sticky top-0 border-b border-border text-text-muted">
                  <tr>
                    <th className="px-3 py-1.5 font-medium border-r border-border">Name</th>
                    <th className="px-3 py-1.5 font-medium border-r border-border">Value</th>
                    <th className="px-3 py-1.5 font-medium border-r border-border">Domain</th>
                    <th className="px-3 py-1.5 font-medium border-r border-border">Path</th>
                    <th className="px-3 py-1.5 font-medium border-r border-border">Expires</th>
                    <th className="px-3 py-1.5 font-medium border-r border-border text-center">HttpOnly</th>
                    <th className="px-3 py-1.5 font-medium text-center">Secure</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {displayCookies.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-6 text-center text-text-muted text-sm">No cookies set for this domain</td>
                    </tr>
                  ) : (
                    displayCookies.map((c, i) => (
                      <tr key={c.id || i} className="hover:bg-surface">
                        <td className="px-3 py-1.5 border-r border-border/60 font-mono text-text truncate max-w-[150px]" title={c.name}>{c.name}</td>
                        <td className="px-3 py-1.5 border-r border-border/60 font-mono text-text-muted truncate max-w-[200px]" title={c.value}>{c.value}</td>
                        <td className="px-3 py-1.5 border-r border-border/60 text-text-muted">{c.domain}</td>
                        <td className="px-3 py-1.5 border-r border-border/60 text-text-muted">{c.path}</td>
                        <td className="px-3 py-1.5 border-r border-border/60 text-text-muted">{c.expires || 'Session'}</td>
                        <td className="px-3 py-1.5 border-r border-border/60 text-center text-text-muted">{c.httpOnly ? 'Yes' : 'No'}</td>
                        <td className="px-3 py-1.5 text-center text-text-muted">{c.secure ? 'Yes' : 'No'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'test_results' && (
          <div className="flex flex-col h-full p-3">
            {!testResults || testResults.length === 0 ? (
              <div className="flex flex-col items-center justify-center text-text-muted h-full py-6">
                {scriptBlocked ? (
                  <p className="text-sm text-center">No tests ran. A script call was blocked: see the message above the response.</p>
                ) : addTest.available ? (
                  <EmptyTests api={addTest} readOnly={testReadOnly} response={activeResponse} />
                ) : (<>
                  <p className="text-sm">No test results available</p>
                  <p className="text-xs text-text-muted mt-1">Add tests in the “Tests” tab using pm.test()</p>
                </>)}
              </div>
            ) : (
              <div className="flex flex-col h-full">
                <div className="mb-3 bg-surface border border-border rounded p-2 px-3 flex items-center justify-between">
                  <span className="font-medium text-text text-sm">
                    Test results
                  </span>
                  <span data-testid="test-results-summary" className={`inline-flex items-center gap-1 text-sm font-medium tabular-nums ${failedTests ? 'text-danger' : 'text-text-muted'}`}>
                    {failedTests
                      ? <><TriangleAlert size={14} aria-hidden="true" />Failed {failedTests} of {checkedTests}</>
                      : checkedTests ? `Passed (${checkedTests}/${checkedTests})` : 'Not checked'}
                  </span>
                </div>
                <div className="flex-1 overflow-auto">
                  <ul className="space-y-2">
                    {testResults.map((result, idx) => (
                      <li key={idx} data-testid="test-result-item" className="flex flex-col p-2.5 rounded bg-background border border-border">
                        <div className="flex items-start">
                          <span className={`mt-0.5 px-1.5 py-0.5 text-2xs font-bold rounded text-white whitespace-nowrap ${result.skipped || result.pending ? 'bg-gray-500' : result.passed ? 'bg-get' : 'bg-delete'}`} data-testid="test-result-status">
                            {result.pending ? 'WAITING' : result.skipped ? 'NOT CHECKED' : result.passed ? 'PASS' : 'FAIL'}
                          </span>
                          <span className="ml-2.5 text-sm text-text font-medium" data-testid="test-result-name">{result.name}</span>
                        </div>
                        {!result.passed && result.error && (
                          <div className={`ml-10 mt-1.5 text-xs p-2 rounded font-mono break-all whitespace-pre-line ${result.skipped ? 'text-text-muted bg-surface' : 'text-delete bg-delete/10'}`}>
                            {result.error}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'visualizer' && activeResponse.visualizerData && (
          <div className="flex flex-col h-full bg-white">
            <iframe
              className="w-full h-full border-none"
              title="visualizer"
              sandbox="allow-scripts"
              srcDoc={visualizerDoc(activeResponse.visualizerData.template, activeResponse.visualizerData.data, window.location.origin)}
            />
          </div>
        )}
      </div>

      {link && activeTab !== 'saved' && (
        <ValidationPanel tabId={vKey} kind="response" currentBody={activeResponse.isBase64 ? '' : activeResponse.body ?? ''}
          onRerun={() => validate('button')} onJump={jump}
          headerExtra={!snapshot && !sample && activeRequest ? (
            <ValidateResponsesSelect />
          ) : undefined} />
      )}

      {snapshotOpen && activeRequest && activeResponse && (
        <SnapshotDialog onClose={() => setSnapshotOpen(false)} onSaved={() => { savedResponses.add(activeResponse); refresh(); }} request={activeRequest} response={activeResponse} sampleElement={sample ? sample.element : undefined} />
      )}

      <CookieManagerModal
        isOpen={isCookieModalOpen}
        onClose={() => setIsCookieModalOpen(false)}
        initialDomain={requestDomain}
      />
    </div>
  );
};

export default ResponseViewer;
