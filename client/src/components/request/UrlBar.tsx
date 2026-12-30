import { useEscape } from '../../hooks/useEscape';
import { ModalOverlay } from '../common/ModalOverlay';
import { SCRIPT_ERROR_TEST } from '../../utils/runReport';
import type React from 'react';
import { withoutFileContent } from '../../utils/historySnapshot';
import { matchesShortcut, formatShortcut, DEFAULT_SHORTCUTS } from '../../utils/shortcuts';
import { Menu } from '../common/Menu';
import { runValidation, afterResponse } from '../../validation/run';
import { xmlWellFormedProblem } from '../../validation/soap';
import { useSampleStore } from '../../store/sampleStore';
import { saveShortcutClaimed } from '../../hooks/useSaveShortcut';
import { useState, useCallback, useEffect, useRef } from 'react';
import { useRequestStore, savedContent, contentOf } from '../../store/requestStore';
import { useAuthStore } from '../../store/authStore';
import { useRefreshBanner } from '../collection/WsdlRefreshDialog';
import { useConflictBanner, savedByLabel, serverFields, savesInFlight } from '../../store/conflictStore';
import { confirmDiscardEdits } from '../../utils/dialog';
import { useCollectionStore, useLoadedTree, type Folder } from '../../store/collectionStore';
import { useFindReplace, useCanBulkEdit } from '../collection/FindReplaceDialog';
import { revealState, removeFavorite } from '../collection/CollectionExplorer';
import { useConsoleStore } from '../../store/consoleStore';
import { useCookieStore } from '../../store/cookieStore';
import { useSettingsStore, useFavoriteIds, toggleFavorite } from '../../store/settingsStore';
import { Save, Play, Code2, Cookie, Activity, Loader2, ChevronDown, MoreHorizontal, FileCheck2, Star, Replace,FileText, Plus } from 'lucide-react';
import { descriptionSummary } from '../../utils/markdown';
import { openRequestDescription, DESCRIPTION_TOO_LONG } from '../common/Description';
import { VariableInput } from '../common/VariableInput';
import { AddressWarning, addressBorder, badInField, sentAddressProblem, type AddressProblem } from './AddressWarning';
import api from '../../api/axios';
import { saveErrorText } from '../../utils/apiError';
import { IconButton } from '../ui/Button';
import { useSaveAndClose, closeIfSaved } from '../../hooks/useSaveAndClose';
import { SaveRequestModal } from './SaveRequestModal';
import { LoadTestModal } from './LoadTestModal';
import { CodeGenModal } from './CodeGenModal';
import { ConfirmModal } from '../common/ConfirmModal';
import { CookieManagerModal } from '../common/CookieManagerModal';
import type { KeyValueItem } from '../../store/requestStore';

import { fileProblem, tempGoneText } from '../../utils/fileBody';
import { notSent } from '../../utils/notSent';
import { usedVariableNames, hostPort } from '../../utils/missingVariables';
import { useFileStore } from '../../store/fileStore';
import { openSaveTemps } from './SaveTempsDialog';
import { bodyWithoutFiles, typedBody, typedCredentials } from '../../utils/historySnapshot';
import isEqual from 'lodash/isEqual';
import { mergeEdits } from '../../utils/mergeEdits';
import { maskRequest } from '../../../../server/src/utils/secretMasks';
import { waitForUploads } from '../../store/fileStore';
import { buildUrlWithParams, parseUrlParams, paramsForUrl } from '../../utils/urlParams';
import { prepareRequest, scriptChain, scriptRequest } from '../../utils/prepareRequest';
import { wsseFaultHint } from '../../utils/wsse';
import { wsseKey } from './Wsse';
import { beginSendWait, endWait, stopForSettings, useKafkaWaitStore, type SendWait } from '../../store/kafkaWaitStore';
import { NOT_FILLED, hasProblems, waitProblems } from '../../utils/kafkaWait';
import { activeWait, waitSupport } from '../../utils/kafkaWaitRun';
import { appRequestContext } from '../../utils/appRequestContext';
import { variableLookup, resolveAllVariables } from '../../utils/variables';
import { folderChainClosestFirst, resolveInheritedAuth } from '../../utils/requestAuth';
import { runPreRequestScript, runTestScript, diffRequestMods, hostFromScript, beforeScriptWrites } from '../../utils/scripts';
import { scriptHostChangeBlocked } from '../../utils/scriptHost';
import { askScriptHost, takeBlockedCalls, useScriptHostStore } from '../../store/scriptHostStore';
import { toRequestPayload } from '../../utils/requestPayload';
import { useToastStore } from '../../store/toastStore';
import { notifyHistoryUpdated } from '../../utils/historySync';
import { useEnvironmentStore } from '../../store/environmentStore';
import { askFirst, sendQuestion, useAskStore } from '../../store/askStore';
import { findMissingVariables, type MissingVariable } from '../../utils/missingVariables';
import { MissingVariablesModal } from '../collection/MissingVariablesModal';
import { isExtensionInstalled, isExtensionBlocked, getExtensionTransportWarnings } from '../../transport/extension';
import { useExtensionStore } from '../../store/extensionStore';
import { canEditCollection, useCanEditCollection, saveDeniedText, isUnsavedTab } from '../../utils/collectionAccess';

function ViewerForkModal({ onClose, onCopy, text }: { onClose: () => void, onCopy: () => void, text: string }) {
  useEscape(onClose);
  return (
    <ModalOverlay data-testid="viewer-fork-modal" role="dialog" aria-modal="true" aria-labelledby="viewer-fork-title">
      <div className="bg-background text-text rounded-lg shadow-xl w-[400px] max-w-[95vw] border border-border flex flex-col overflow-hidden">
        <div className="p-4 border-b border-border bg-surface">
          <h2 id="viewer-fork-title" className="text-lg font-bold text-text">You can only view this request</h2>
        </div>
        <div className="p-4 text-sm text-text-muted">
          <p>{text}</p>
        </div>
        <div className="p-4 border-t border-border bg-surface flex justify-end gap-2">
          <button data-testid="viewer-fork-cancel" onClick={onClose} className="px-4 py-2 text-sm font-medium text-text-muted hover:text-text rounded">Cancel</button>
          <button data-testid="viewer-fork-copy" onClick={onCopy} className="px-4 py-2 text-sm font-medium bg-primary-strong text-white rounded hover:bg-primary-strong-hover">Copy to my workspace</button>
        </div>
      </div>
    </ModalOverlay>
  );
}

const IGNORED_MISSING = new Set<string>();
// Another environment may define them, or need them: ask again.
useEnvironmentStore.subscribe((s, prev) => { if (s.activeEnvironmentId !== prev.activeEnvironmentId) IGNORED_MISSING.clear(); });
const SHOWN_TRANSPORT_WARNINGS = new Set<string>();

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];

// ── URL ↔ Params Sync ─────────────────────────────────────────────────────────

// Headers the network layer adds itself; surfaced in the Console for debugging.
function withAutoHeaders(headers: Record<string, string>, body: unknown): Record<string, string> {
  if (body == null || body === '' || typeof body === 'object') return headers;
  if (Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) return headers;
  return { ...headers, 'Content-Length': String(new TextEncoder().encode(String(body)).length) };
}

// ── UrlBar ────────────────────────────────────────────────────────────────────

// A browser reports CORS, mixed-content, certificate and DNS failures all as the same
// opaque TypeError, so the message lists the likely causes and names the ones we can detect.
const CONFLICT_FIELDS: Record<string, string> = {
  name: 'Name', method: 'Method', url: 'URL', params: 'Params', auth: 'Authorization', headers: 'Headers', body: 'Body',
  preRequestScript: 'Pre-request script', testScript: 'Tests', description: 'Description', settings: 'Settings',
};
/** The fields that differ, side by side; `only` narrows it to what both sides changed. */
function conflictDiff(remote: Record<string, any>, local: Record<string, any>, only?: string[]): React.ReactNode {
  const text = (k: string, v: any): string => {
    if (v == null || v === '') return '';
    if (Array.isArray(v)) return v.map((h: any) => `${h.key}: ${h.value}${h.enabled === false ? ' (disabled)' : ''}`).join('\n');
    if (k === 'auth') return v.type === 'none' ? '' : JSON.stringify(maskRequest({ auth: v }).auth, null, 2);
    if (k === 'body') return v.mode === 'none' ? '' : v.raw ?? JSON.stringify(v, null, 2);
    return typeof v === 'string' ? v : JSON.stringify(v, null, 2);
  };
  const rows = Object.keys(CONFLICT_FIELDS).filter((k) => (!only || only.includes(k)) && !isEqual(remote[k] ?? '', local[k] ?? ''))
    .map((k) => { const a = text(k, remote[k]), b = text(k, local[k]); return [k, a, a && a === b ? `${b}\n(a different value that is not shown)` : b]; });
  if (!rows.length) return null;
  const cell = 'font-mono text-xs whitespace-pre-wrap break-all max-h-24 overflow-auto rounded border border-border bg-surface p-2';
  return (
    <div data-testid="conflict-diff" className="mb-6 -mt-2 flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 text-xs font-semibold text-text-muted"><span>On server</span><span>Your version</span></div>
      {rows.map(([k, a, b]) => (
        <div key={k}>
          <div className="text-xs text-text-muted mb-1">{CONFLICT_FIELDS[k]}</div>
          <div className="grid grid-cols-2 gap-3"><pre className={cell}>{a || '(empty)'}</pre><pre className={cell}>{b || '(empty)'}</pre></div>
        </div>
      ))}
    </div>
  );
}

// An opaque no-cors request resolves iff the server answered, so if the real request failed
// but this one resolves, the server is reachable and the browser's CORS check is what blocked it.
async function isCorsBlocked(url: string): Promise<boolean> {
  try {
    await fetch(url, { mode: 'no-cors', method: 'GET', signal: AbortSignal.timeout(5000) });
    return true;
  } catch { return false; }
}

/**
 * The text of a request that got no answer, as paragraphs split by blank lines: the cause, the advice, then (only
 * on an https app with an http URL) the mixed-content note, then the "Why?" details. NetworkErrorPanel reads it in this order.
 */
export function describeNetworkError(url: string, corsBlocked = false): string {
  // An undefined {{variable}} is the cause, not the network: name it instead of listing CORS/SSL guesses.
  const undefinedVars = [...new Set([...url.matchAll(/\{\{\s*([^}$]+?)\s*\}\}/g)].map((m) => m[1]))];
  if (undefinedVars.length) {
    return [`Variable${undefinedVars.length > 1 ? 's' : ''} not defined in the current environment: ${undefinedVars.join(', ')}.`, 'Select an environment that defines it, or add it to Global.'].join('\n\n');
  }
  const mixedContent = typeof window !== 'undefined' && window.location.protocol === 'https:' && /^http:\/\//i.test(url);
  const isHttps = /^https:\/\//i.test(url);
  if (corsBlocked) {
    const extension = (window as any).electron || isExtensionInstalled()
      ? 'The request was sent through the desktop app / extension, so check the extension is allowed for this site.'
      : isExtensionBlocked()
        ? 'The reqSpace extension is installed, but this site is not in its allowed list.\nAllow this site in the extension, then send again.'
        : 'Extension not installed.\nInstall the reqSpace extension or the desktop app (Get app button) to send requests to servers that block CORS.';
    return [`Blocked by CORS: ${url}`, '', `The browser blocked the response, not the server. The server is reachable, but it does not allow requests from this web page (${window.location.origin}).`, '', extension, 'Alternatively, make the server send an Access-Control-Allow-Origin header for this origin.'].join('\n');
  }
  const target = hostPort(url);
  // The browser cannot tell a refused connection from a DNS or SSL failure, so the lead names the address only.
  const out = [`Could not connect to ${target}.`, 'Check that the server is running and the host and port are right, then send again.'];
  if (mixedContent) out.push('This app runs on https, so the browser blocks plain http requests. Use an https address.');
  const why = [`Your computer could not open a connection to ${target}: usually no server is running there or the port is wrong. The request was not sent, so the server did not see it.`];
  if (isHttps) why.push('SSL/certificate error: for a self-signed or expired certificate the browser blocks the request and cannot say why. Hint: turn off “Verify SSL” in Global settings to skip certificate validation - neither the web browser nor the extension can honor it, so send the request with the desktop app.');
  why.push('Other likely causes: the server blocks cross-origin (CORS) requests, a wrong URL or DNS failure, no network, or an ad blocker. Install the browser extension to send requests to servers that block CORS.');
  out.push(why.join('\n\n'));
  return out.join('\n\n');
}

/** Find and replace in the folder (or collection) of the open request; editors only. */
function useFindReplaceHere() {
  const collectionId = useRequestStore((s) => (s.activeRequest?._id ? s.activeRequest.collectionId : undefined));
  const folderId = useRequestStore((s) => s.activeRequest?.folderId);
  const collection = useCollectionStore((s) => s.collections.find((c) => c._id === collectionId));
  const folderName = useLoadedTree().folders.find((f) => f._id === folderId)?.name;
  const canBulkEdit = useCanBulkEdit()(collection);
  if (!collection || !canBulkEdit) return null;
  return {
    label: `Find and replace in ${(folderId && folderName) || collection.name}…`,
    open: () => useFindReplace.getState().open({ collectionId: collection._id, folderId: folderId || null, mode: 'text' }),
  };
}

function FindReplaceButton() {
  const here = useFindReplaceHere();
  if (!here) return null;
  return (
    <IconButton data-testid="url-find-replace" title={here.label} aria-label={here.label} className="text-text-muted max-sm:hidden" onClick={here.open}>
      <Replace size={16} />
    </IconButton>
  );
}

export function UrlBar() {
  const crumbCollections = useCollectionStore(st => st.collections);
  // Every loaded folder, not only the collection's top level: a nested request (or a folder moved into another) keeps its full path.
  const crumbFolders = useLoadedTree().folders;
  // Favorites are personal (per user, per workspace), so viewers can star too.
  const favWsId = useAuthStore(s => s.activeWorkspace?._id);
  const favIds = useFavoriteIds('request', favWsId);
  const { activeWorkspace } = useAuthStore();
  const {
    activeRequest,
    updateActiveRequest,
    setResponseForTab,
    setSending,
    sendingTabs,
    markSaved,
  } = useRequestStore();
  const [isSaveModalOpen, setIsSaveModalOpen] = useState(false);
  const [saveMenu, setSaveMenu] = useState<HTMLElement | null>(null);
  const [moreMenu, setMoreMenu] = useState<HTMLElement | null>(null);
  const findReplace = useFindReplaceHere();
  const [confirmConfig, setConfirmConfig] = useState<{ isOpen: boolean; testId?: string; tone?: 'danger' | 'primary'; title: string; message: string; confirmLabel: string; details?: React.ReactNode; extraAction?: { label: string; onClick: () => void }; onConfirm: () => void; onCancel: () => void }>({ isOpen: false, title: '', message: '', confirmLabel: '', onConfirm: () => {}, onCancel: () => {} });
  const [isLoadTestModalOpen, setIsLoadTestModalOpen] = useState(false);
  const [isCodeGenOpen, setIsCodeGenOpen] = useState(false);
  const [isCookieModalOpen, setIsCookieModalOpen] = useState(false);
  const [isRenamingTitle, setIsRenamingTitle] = useState(false);
  const titleRef = useRef<HTMLButtonElement>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [isViewerForkModalOpen, setIsViewerForkModalOpen] = useState(false);

  const isDirty = !!activeRequest?.isDirty;
  // Collection access: Can view on this request's collection = no Save, read-only URL (like a workspace viewer).
  const canEditActive = useCanEditCollection(activeRequest?.collectionId);
  const sending = sendingTabs[activeRequest?.tabId ?? ''];

  const handleUrlChange = useCallback((newUrl: string) => {
    if (!activeRequest) return;
    updateActiveRequest({ url: newUrl, params: paramsForUrl(newUrl, activeRequest.params || []) });
  }, [activeRequest, updateActiveRequest]);

  // Pasting a whole cURL command fills in method, URL, headers, body and auth.
  const handleUrlPaste = useCallback((e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData?.getData('text') ?? '';
    if (!activeRequest || !activeWorkspace || !/^\s*curl\s/i.test(text)) return;
    e.preventDefault();
    api.post('/requests/import/curl', { workspaceId: activeWorkspace._id, curl: text }).then(res => {
      const d = res.data;
      const toItems = (list: any[]) => (list || []).map((h: any) => ({ key: h.key, value: h.value, enabled: h.enabled !== false }));
      updateActiveRequest({
        method: d.method,
        url: d.url,
        params: parseUrlParams(d.url),
        headers: toItems(d.headers),
        body: d.body,
        ...(d.auth ? { auth: d.auth } : {}),
      });
    }).catch(() => useToastStore.getState().addToast('error', 'Could not parse the pasted cURL command'));
  }, [activeRequest, activeWorkspace, updateActiveRequest]);

  const handleParamsChange = useCallback((params: KeyValueItem[]) => {
    if (!activeRequest) return;
    const newUrl = buildUrlWithParams(activeRequest.url, params);
    updateActiveRequest({ params, url: newUrl });
  }, [activeRequest?.url, updateActiveRequest]);

  // Expose handleParamsChange via window so KeyValueEditor can call it when in Params tab
  (window as any).__onParamsChange = handleParamsChange;

  // Ask once about names no scope defines; "Run Anyway" is remembered for the session.
  const [missing, setMissing] = useState<MissingVariable[] | null>(null);
  const usedNames = useRef<string[]>([]); // every variable the send uses, so the dialog never offers an environment that loses one
  // The address is checked only on Send, after every pre-request script (collection, folders, request) has run:
  // a script may complete it. The warning stays until the address is edited or sent again; the request still goes.
  const [sentProblems, setSentProblems] = useState<Record<string, { url: string; problem: AddressProblem | null }>>({});
  const sentCheck = sentProblems[activeRequest?.tabId ?? ''];
  const address = { problem: sentCheck && sentCheck.url === activeRequest?.url ? sentCheck.problem : null };
  // "Send without waiting", after Kafka could not be reached: this one Send skips the wait.
  const noWait = useRef(false);
  const handleSend = (skipWait?: unknown) => {
    // One Send per tab at a time (the shortcut reaches here while Cancel is showing).
    // Nor while the question before sending is open: a second Enter or Ctrl+Enter never confirms it.
    if (!activeRequest || useRequestStore.getState().sendingTabs[activeRequest.tabId!] || useAskStore.getState().question) return;
    noWait.current = skipWait === true;
    useKafkaWaitStore.setState((s) => ({ showErrors: { ...s.showErrors, [activeRequest.tabId!]: false } }));
    const wait = noWait.current ? null : activeWait(activeRequest);
    if (wait && waitSupport() === 'ok' && hasProblems(waitProblems(wait))) {
      stopForSettings(activeRequest.tabId!);
      notSent(activeRequest.tabId, NOT_FILLED, useRequestStore.getState().responsesByTab[activeRequest.tabId!]);
      return;
    }
    // A file row with nothing to send stops the Send; sending without the file would look like success.
    const fileWhy = fileProblem(activeRequest.body);
    const last = useRequestStore.getState().responsesByTab[activeRequest.tabId!];
    if (fileWhy !== null) { notSent(activeRequest.tabId, fileWhy, last); return; }
    // A temporary file of a window that is gone: the same words wherever its name is used.
    const temps = useFileStore.getState().temp;
    const goneTemp = [...usedVariableNames(activeRequest)].find((n) => n.startsWith('temp.') && !temps[n]);
    if (goneTemp) { notSent(activeRequest.tabId, tempGoneText(goneTemp), last); return; }
    const env = useEnvironmentStore.getState();
    const col = useCollectionStore.getState().collections.find(c => c._id === activeRequest.collectionId);
    const keys = [
      ...(env.globalEnvironment?.variables || []),
      ...(env.environments.find(e => e._id === env.activeEnvironmentId)?.variables || []),
      ...(col?.variables || []),
      ...env.userProfileVariables,
    ].map(v => v.key).concat(Object.keys(temps));
    const r: any = activeRequest;
    // Collection and folder scripts run before the request and may define variables it uses.
    const { foldersByCollection } = useCollectionStore.getState();
    const folders = (foldersByCollection[activeRequest.collectionId ?? ''] ?? []) as Folder[];
    const scripts = [col, ...folderChainClosestFirst(activeRequest.folderId, folders)]
      .map(g => ({ label: 'Parent', fields: { preRequestScript: g?.preRequestScript, testScript: g?.testScript } }));
    const sources = [...scripts, { label: r.name || 'Request', fields: { url: r.url, params: r.params, headers: r.headers, auth: r.auth, body: r.body, preRequestScript: r.preRequestScript, testScript: r.testScript } }];
    const found = findMissingVariables(sources, keys, variableLookup(activeRequest.collectionId)).filter(m => !IGNORED_MISSING.has(m.name));
    usedNames.current = findMissingVariables(sources, [], variableLookup(activeRequest.collectionId)).map(m => m.name);
    if (found.length) setMissing(found); else sendAfterAsking();
  };

  // After the checks and before any script: an environment that asks before sending (environment-color-spec).
  const sendAfterAsking = () => {
    if (!activeRequest) return;
    const question = sendQuestion(activeRequest);
    if (!question) { void doSend(); return; }
    const { tabId } = activeRequest;
    void askFirst(question).then((ok) => {
      const now = useRequestStore.getState();
      if (ok && now.activeRequest?.tabId === tabId && !now.sendingTabs[tabId!]) void doSend();
    });
  };

  const doSend = async () => {
    if (!activeRequest) return;
    // Captured now, not re-read from the store later — the user may switch
    // tabs while this request is in flight, and the response still has to
    // land on the tab that actually sent it.
    const tabId = activeRequest.tabId!;
    const startTime = Date.now();
    // Set once the request is fully built, so a failed send can still be logged.
    let sentSnapshot: Record<string, unknown> | null = null;
    let historyRecorded = false;
    let waiting: SendWait | null = null;
    endWait(tabId);
    const abortController = new AbortController();
    // The URL after variable resolution, for error messages.
    let sentUrl = activeRequest.url;
    const recordHistory = (payload: Record<string, unknown>) => {
      if (historyRecorded) return;
      historyRecorded = true;
      const workspaceId = useAuthStore.getState().activeWorkspace?._id;
      if (useSettingsStore.getState().settings.saveHistory === false || !workspaceId || !sentSnapshot) return;
      api.post(`/workspaces/${workspaceId}/history`, { requestSnapshot: withoutFileContent(sentSnapshot), testResults: [], ...payload })
        .then(() => notifyHistoryUpdated())
        .catch(err => console.error('Failed to save history', err));
    };
    try {
      setSending(tabId, abortController);
      takeBlockedCalls();
      useScriptHostStore.setState((s) => ({ blocked: { ...s.blocked, [tabId]: [] } }));

      const { collections, foldersByCollection } = useCollectionStore.getState();
      // There's no flat top-level folders list — each bucket is keyed by
      // direct parent (a folder id for nested ones, else the collection id).
      const allFolders = Object.values(foldersByCollection).filter((v): v is Folder[] => Array.isArray(v)).flat();
      const colId = activeRequest.collectionId;
      const collection = collections.find(c => c._id === colId);

      const scripts = scriptChain(activeRequest, collection, allFolders);

      // Local variables map spanning pre-request and test scripts
      const localVariables = new Map<string, string>();

      // 1. Run combined Pre-request script
      const origRequest = scriptRequest(activeRequest);
      // The request's own address, before its script could change it or a variable in it.
      const ownUrl = resolveAllVariables(activeRequest.url || '', colId, undefined, localVariables, { url: true, onWarn: () => {} });
      const fromScript = hostFromScript(activeRequest.url || '', colId, localVariables);
      const undoScript = beforeScriptWrites(colId, localVariables);
      const preResult = await runPreRequestScript(scripts.preRequest, colId, undefined, localVariables, origRequest, abortController.signal);
      // EXPLORE-R3-PRESCRIPT: like Postman, a pre-request script that fails stops the send (the runner already fails the row).
      const preError = preResult?.testResults?.find((t: any) => t.name === SCRIPT_ERROR_TEST && !t.passed);
      // A script cut off by the time limit still lets the request go (BUG-10); one that throws stops it.
      if (preError && preError.error !== 'Canceled' && !/^Script timed out/.test(String(preError.error)) && !abortController.signal.aborted) {
        throw Object.assign(new Error(`Nothing was sent: the pre-request script failed.\n\n${preError.error}`), { code: 'PRE_SCRIPT' });
      }

      // 2. Variables, params, auth, body and settings, the same way the runner and load tester do it.
      // pm.request changes made by the pre-request script (F1.2)
      const mods = diffRequestMods(origRequest, preResult?.requestMods);
      const { payload, baseUrl, wire, wsse } = await prepareRequest(activeRequest, appRequestContext(colId, { collection, folders: allFolders, mods, scriptHeaders: preResult }, { localVariables }));
      sentUrl = baseUrl;
      const hostBlocked = scripts.preRequest || fromScript ? await scriptHostChangeBlocked(ownUrl, payload.url, askScriptHost, fromScript) : null;
      if (hostBlocked) undoScript();
      if (abortController.signal.aborted) throw Object.assign(new Error('canceled'), { name: 'CanceledError' });
      if (hostBlocked) throw Object.assign(new Error(hostBlocked), { code: 'PRE_SCRIPT' });
      const checkedUrl = activeRequest.url;
      setSentProblems((p) => ({ ...p, [tabId]: { url: checkedUrl, problem: sentAddressProblem(baseUrl, 'HTTP', colId) } }));
      const { method: reqMethod, url: finalUrl, headers: reqHeaders, body: requestBody } = payload as typeof payload & { headers: Record<string, string> };

      // name/rawUrl: restoring or saving from History must give back the {{variable}} form, not the resolved URL.
      const sentAuth = resolveInheritedAuth(activeRequest.auth, folderChainClosestFirst(activeRequest.folderId, allFolders), collection);
      sentSnapshot = { ...(activeRequest.settings?.waitForMessage ? { settings: { waitForMessage: activeRequest.settings.waitForMessage } } : {}), method: reqMethod, url: finalUrl, rawUrl: activeRequest.url, name: activeRequest.name, requestId: activeRequest._id, headers: reqHeaders, body: requestBody, rawBody: mods?.body === undefined ? typedBody(activeRequest.body) : undefined,
        ...typedCredentials(sentAuth, activeRequest.headers?.filter((h) => !(h?.key in (mods?.headers ?? {})))) };
      const { sendRequest, getTransport, BrowserTransport, ExtensionTransport, getBrowserTransportWarnings } = await import('../../transport');
      const reqPayload = { ...payload, signal: abortController.signal };
      
      // A plain browser fetch() silently ignores forbidden headers, SSL
      // verification being off and proxy settings - say so instead.
      const transport = getTransport();
      if (transport instanceof BrowserTransport || transport instanceof ExtensionTransport) {
        const warnings = transport instanceof BrowserTransport ? getBrowserTransportWarnings(reqPayload) : getExtensionTransportWarnings(reqPayload);
        // "Verify SSL is off" is logged once until the Console is cleared; other warnings on every send.
        warnings.forEach((message) => {
          const dup = message.startsWith('“Verify SSL” is off') && useConsoleStore.getState().logs.some(l => l.type === 'warn' && l.message === message);
          if (!dup) useConsoleStore.getState().addLog({ type: 'warn', message });
        });
        // Toast each warning once per session; the Console still logs it on every send.
        // The "Verify SSL is off" warning stays in the Console only (it is the global default).
        warnings.filter((m) => !SHOWN_TRANSPORT_WARNINGS.has(m) && !m.startsWith('“Verify SSL” is off')).forEach((message) => {
          SHOWN_TRANSPORT_WARNINGS.add(message);
          useToastStore.getState().addToast('info', message);
        });
      }

      // A SOAP body (WSDL-linked, or an XML body with an Envelope) that is not well-formed is sent anyway, with a note.
      const rawBody = activeRequest.body?.mode === 'raw' && activeRequest.body.rawLanguage === 'xml' && typeof requestBody === 'string' ? requestBody : '';
      const xmlProblem = rawBody && (activeRequest.settings?.schema || /:Envelope\b|<Envelope\b/.test(rawBody)) ? xmlWellFormedProblem(rawBody) : null;
      const sendWarning = xmlProblem ? `The body is not well-formed XML: ${xmlProblem}. Sent anyway.` : undefined;

      // File variables are filled in only here, for the transport: history, the Console and the scripts keep `payload`.
      const wired = await wire();
      // "Wait for a Kafka message": listening before the request goes out.
      waiting = noWait.current ? null : await beginSendWait(tabId, activeRequest, { collectionId: colId, localVariables }, abortController.signal);
      if (abortController.signal.aborted) throw Object.assign(new Error('canceled'), { name: 'CanceledError' });
      if (waiting?.notSent) {
        const last = useRequestStore.getState().responsesByTab[tabId];
        if (waiting.notSent.kind === 'invalid') { stopForSettings(tabId); notSent(tabId, waiting.notSent.why, last); return; }
        setResponseForTab(tabId, { status: 0, statusText: 'Not sent', headers: {}, body: waiting.notSent.why, responseTime: 0, size: 0 });
        waiting.attach();
        useConsoleStore.getState().addLog({ type: 'warn', message: waiting.notSent.why });
        return;
      }
      waiting?.sent();
      const res = await sendRequest({ ...wired, signal: abortController.signal });
      // The Console and the response show the message that left, with its WS-Security header.
      const sentBody = wsse.sent?.xml ?? requestBody;
      // Capture Set-Cookie into the jar when the transport exposes it
      // (extension/desktop; a plain browser fetch() hides this header).
      useCookieStore.getState().storeSetCookies(finalUrl, (res.headers as any)?.['set-cookie'] ?? (res.headers as any)?.['Set-Cookie']);
      const endTime = Date.now();
      const responseTime = res.responseTime || (endTime - startTime);
      const responseBody = typeof res.body === 'string'
        ? res.body
        : JSON.stringify(res.body || res, null, 2);
      const isBase64 = !!res.isBase64;
      waiting?.answered(isBase64 ? '' : responseBody, res.status);

      // Manually save history if enabled
      recordHistory({
        // Bodies over 512KB are not stored in history (the server rejects huge ones with 413); keep only a note with the size.
        responseBody: (res.size || 0) > 512 * 1024 ? `[Response body not saved to history: ${((res.size || 0) / (1024 * 1024)).toFixed(1)} MB, over the 512 KB limit]` : responseBody,
        responseStatus: res.status,
        responseStatusText: res.statusText,
        responseHeaders: res.headers,
        responseTime,
        responseSize: res.size || 0,
      });


      // 3. Run combined Test script
      const scriptReturn = await runTestScript(scripts.test, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers || {},
        body: responseBody,
        time: responseTime,
      }, colId, undefined, localVariables, {
        ...origRequest, url: reqPayload.url, method: reqPayload.method, headers: reqPayload.headers || {},
        body: typeof requestBody === 'string' ? requestBody : undefined,
      }, abortController.signal);

      const testResults = [
        ...(preResult?.testResults || []),
        ...(scriptReturn?.testResults || [])
      ];
      const visualizerData = scriptReturn?.visualizerData;

      setResponseForTab(tabId, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers || {},
        body: responseBody,
        isBase64,
        responseTime,
        size: res.size || 0,
        oversized: res.oversized,
        blob: res.blob,
        viaProxy: !!payload.localProxy && !(transport instanceof BrowserTransport),
        sendWarning: wsse.note ?? sendWarning,
        sendWarningQuiet: wsse.quiet,
        wsse: wsse.sent && { xml: wsse.sent.xml, start: wsse.sent.start, end: wsse.sent.end, at: wsse.sent.at.toLocaleTimeString('en-GB'), key: wsseKey(sentAuth, activeRequest.body) },
        wsseHint: wsse.sent ? wsseFaultHint(responseBody) : '',
        testResults,
        visualizerData,
      } as any);
      waiting?.attach();
      // The transport could not send it at all (the extension's disk is full): the response area says why, and a toast.
      if (res.status === 0 && res.statusText === 'Not sent') useToastStore.getState().addToast('error', String(responseBody).split('\n')[0], undefined, 'Not sent');
      // A real response replaces a sample shown in this tab; its old check no longer applies.
      useSampleStore.getState().close(tabId);
      afterResponse(tabId, activeRequest, { status: res.status, headers: res.headers || {}, body: responseBody, isBase64, oversized: res.oversized });

      // Log to Console Drawer. Log the headers and URL that were actually
      // sent (`reqHeaders` / `finalUrl`), not a fresh re-derivation from
      // activeRequest.headers — that one dropped the Cookie header, the
      // resolved auth header, Content-Type, anything a pre-request script
      // wrote or removed, and any apikey-in-query auth appended to the URL,
      // and it resolved variables without the local-variable scope. The
      // Console is meant to show the request as it left the app.
      useConsoleStore.getState().addLog({
        type: 'request',
        method: activeRequest.method,
        url: finalUrl,
        status: res.status,
        time: responseTime,
        requestHeaders: withAutoHeaders(reqHeaders, requestBody),
        // form-data mode makes requestBody a {_isFormData, items} object.
        // The drawer renders this straight into a <pre>, and React throws on
        // an object child — so it has to be a string by the time it lands.
        requestBody: typeof sentBody === 'string' ? sentBody : JSON.stringify(bodyWithoutFiles(sentBody), null, 2),
        responseHeaders: res.headers || {},
        responseBody,
      });
    } catch (err: any) {
      // Stopped before the transport (a file variable that cannot be filled in): nothing was sent, the last response stays.
      if (err?.name === 'NotSentError' || err?.name === 'FileMissingError') {
        notSent(tabId, err.message, useRequestStore.getState().responsesByTab[tabId]);
        return;
      }
      if (err.name === 'CanceledError' || err.message === 'canceled') {
        setResponseForTab(tabId, {
          status: 0,
          statusText: 'Canceled',
          headers: {},
          body: 'You canceled the request.',
          responseTime: Date.now() - startTime,
          size: 0,
        });
        waiting?.failed();
        return;
      }
      // Nothing to send: say so by the URL field, not as a response.
      if (err?.code === 'EMPTY_URL') {
        setSentProblems((p) => ({ ...p, [tabId]: { url: activeRequest.url, problem: { level: 'error', code: 'empty', message: 'Enter a request URL.', resolved: '' } } }));
        return;
      }
      const isNetworkError = !err.response && err instanceof TypeError
        && /failed to fetch|networkerror|load failed/i.test(err.message);
      // Input the user must fix (e.g. empty URL) is not a server failure.
      // An address the browser cannot parse (EXPLORE-R2-BADURL) is the user's input too.
      const isClientError = err?.code === 'PRE_SCRIPT' || err?.code === 'INVALID_URL' || (!err.response && /failed to parse url|invalid url/i.test(String(err?.message ?? '')));
      const corsBlocked = isNetworkError && !/\{\{/.test(sentUrl) && await isCorsBlocked(sentUrl);
      // Without the extension a CORS block can only be fixed by installing it (or allowing this site): show how.
      if (corsBlocked && !(window as any).electron && !isExtensionInstalled()) {
        useExtensionStore.getState().setCorsFailed(true);
        useExtensionStore.getState().offerDownload();
      }
      const errorBody = err.response?.data
        ? JSON.stringify(err.response.data, null, 2)
        : isNetworkError
          ? describeNetworkError(sentUrl, corsBlocked)
          : err.message;
      setResponseForTab(tabId, {
        status: err.response?.status || ((isNetworkError || isClientError) ? 0 : 500),
        statusText: err.response?.statusText || (isNetworkError ? 'Could not send' : err?.code === 'PRE_SCRIPT' ? 'Pre-request script error' : isClientError ? 'Invalid request' : 'Error'),
        headers: err.response?.headers || {},
        body: errorBody,
        responseTime: 0,
        size: 0,
      });
      waiting?.failed();
      waiting?.attach();

      // A request that never got a response is still part of the history,
      // recorded with status 0 so it reads as a network failure.
      recordHistory({
        responseBody: errorBody,
        responseStatus: err.response?.status || ((isNetworkError || isClientError) ? 0 : 500),
        responseStatusText: err.response?.statusText || (isNetworkError ? 'Could not send' : err?.code === 'PRE_SCRIPT' ? 'Pre-request script error' : isClientError ? 'Invalid request' : 'Error'),
        responseHeaders: {},
        responseTime: Date.now() - startTime,
        responseSize: 0,
      });

      useConsoleStore.getState().addLog({
        type: 'request',
        method: activeRequest.method,
        url: activeRequest.url,
        status: err.response?.status || ((isNetworkError || isClientError) ? 0 : 500),
        time: 0,
        responseBody: errorBody,
      });
    } finally {
      useScriptHostStore.setState((s) => ({ blocked: { ...s.blocked, [tabId]: takeBlockedCalls() } }));
      setSending(tabId, null);
    }
  };

  // The tab is marked saved optimistically; a failed PUT has to undo that and
  // say so, or the user walks away believing the change is stored.
  // Applies to the tab that was saved, which is not necessarily the active one
  // by the time the server answers.
  const markTabDirty = (tabId?: string) => {
    if (!tabId) return;
    const st = useRequestStore.getState();
    st.updateTab(tabId, { isDirty: true });
    if (st.activeTabId === tabId) st.updateActiveRequest({ isDirty: true });
  };
  const reportSaveFailure = (err: any, tabId?: string) => {
    markTabDirty(tabId);
    if (err?.response?.data?.code === 'DESCRIPTION_TOO_LONG') {
      // Nothing of this save is stored (one save, one result): say why and show the description. Not a fault.
      useToastStore.getState().addToast('error', DESCRIPTION_TOO_LONG, undefined, 'Not saved');
      if (tabId && useRequestStore.getState().activeTabId === tabId) openRequestDescription();
      return;
    }
    console.error('Failed to update request', err);
    const status = err?.response?.status;
    if (status === 403) {
      // Permission was downgraded: the axios interceptor already toasted the
      // reason; offer to keep the work as a copy in a workspace the user can edit.
      setIsViewerForkModalOpen(true);
    } else if (status === 404) {
      // EXPLORE-R3-DEL-SAVE: the dialog alone (a toast said the same thing at the same time).
      setConfirmConfig({
        isOpen: true,
        title: 'Request was deleted',
        message: 'This request was deleted on the server. Save your version as a new request?',
        confirmLabel: 'Save as new',
        onConfirm: () => { setConfirmConfig((c: any) => ({ ...c, isOpen: false })); setIsSaveModalOpen(true); },
        onCancel: () => setConfirmConfig((c: any) => ({ ...c, isOpen: false })),
      });
    } else {
      useToastStore.getState().addToast('error', saveErrorText(err));
    }
  };

  // "Save and close" on a never-saved request: close its tab once the Save dialog saved it.
  const closeAfterDialog = useRef<string | null>(null);

  /** Resolves true only when the server has the changes. */
  const handleSaveClick = async (isAutoSave = false, keepTemps = false, savedNote?: string): Promise<boolean> => {
    if (!activeRequest) return false;
    const canSave = canEditCollection(activeRequest.collectionId) && !activeRequest.lostAccess;
    if (!canSave) {
      if (!isAutoSave) setIsViewerForkModalOpen(true);
      return false;
    }

    // Temporary files of this window are not saved with the request: one dialog says what will be lost and offers to keep them.
    const tempFiles = useFileStore.getState().temp;
    const usedTemps = isAutoSave || keepTemps ? [] : [...usedVariableNames(activeRequest)].filter((n) => tempFiles[n]);
    if (usedTemps.length) { openSaveTemps(activeRequest.name || 'Untitled request', usedTemps); return false; }

    if (activeRequest.collectionId && activeRequest._id) {
      const savingTabId = activeRequest.tabId;
      const inFlight = savingTabId ?? '';
      savesInFlight.set(inFlight, (savesInFlight.get(inFlight) ?? 0) + 1);
      try {
        // 1. Instant local DB save
        import('../../db').then(({ db }) => {
          if (activeRequest._id) db.requests.update(activeRequest._id, { ...activeRequest });
        });

        // Instant UI update; the last-saved reference moves only once the server has the save.
        markSaved(true);
        const savedSnapshot = activeRequest;
        const confirmSaved = (r: any, saved = savedSnapshot, fields: Record<string, any> = {}) => {
          if (savingTabId) useRequestStore.getState().confirmSaved(savingTabId, saved, {
            ...fields,
            updatedAt: r.updatedAt, version: r.version, updatedBy: r.updatedBy ?? null, updatedBySession: r.updatedBySession ?? null, isConflicted: false,
          });
          import('../../db').then(({ db }) => {
            if (activeRequest._id) db.requests.update(activeRequest._id, { ...fields, updatedAt: r.updatedAt, version: r.version });
          });
        };

        await waitForUploads();
        // The server's update schema is `.strict()` and only accepts these
        // request fields — sending the whole tab object (tabId, isDirty,
        // isConflicted, collectionId, _id, a form-data row's File, ...) gets
        // the PUT rejected with a 400.
        const updatePayload = {
          ...toRequestPayload(activeRequest),
          folderId: activeRequest.folderId ?? null,
        };
        // CONFLICT-SESSION: the server saves only if the stored version is the one this tab edited, or a newer one this
        // same client session wrote; otherwise it answers 409 STALE with the current version (no GET before the save).
        const put = (baseVersion?: number) =>
          api.put(`/requests/${activeRequest._id}`, typeof baseVersion === 'number' ? { ...updatePayload, baseVersion } : updatePayload);

        let res;
        try {
          res = await put(activeRequest.version);
        } catch (err: any) {
          const remoteReq = err?.response?.status === 409 && err.response.data?.code === 'STALE' ? err.response.data.current : null;
          if (!remoteReq) throw err;
          if (isAutoSave) { markTabDirty(savingTabId); return false; } // Silent abort for auto-save conflict
          const me = useAuthStore.getState().user?.id;
          // A find and replace is named as such, not as "you in another browser".
          const replacedBy = savingTabId ? (useRefreshBanner.getState().byTab[savingTabId]?.request ?? useConflictBanner.getState().byTab[savingTabId]?.server) : null;
          const bulk = replacedBy?.version === remoteReq.version ? replacedBy?._bulkReplace : null;
          const who = !bulk ? savedByLabel(remoteReq, me) : bulk.byUserId === me ? 'your find and replace' : `${bulk.by || 'another user'} (find and replace)`;
          // Cancel: the tab stays marked and its banner offers the server version later.
          const keepConflict = () => {
            updateActiveRequest({ isConflicted: true, isDirty: true }); // revert isDirty so user can decide
            if (savingTabId) useConflictBanner.getState().put(savingTabId, { by: who, server: bulk ? { ...remoteReq, _bulkReplace: bulk } : remoteReq });
          };

          // UX-1230-1: what only the other side changed is kept; only what both changed is a question. With no known
          // starting point (the page was reloaded since) the whole request is.
          const base = savedContent(savingTabId);
          const mine = contentOf(savedSnapshot), theirs = contentOf(remoteReq);
          const merge = base ? mergeEdits(base, mine, theirs, [['url', 'params']]) : null;
          const saveOver = async () => {
            if (!merge) { confirmSaved((await put(remoteReq.version)).data); }
            else {
              const { data } = await api.put(`/requests/${activeRequest._id}`, { ...merge.merged, folderId: remoteReq.folderId ?? null, baseVersion: remoteReq.version });
              const kept: any = Object.fromEntries(merge.theirs.map((k) => [k, (serverFields(remoteReq) as any)[k]]));
              // What was typed into one of those fields while saving stays, as an unsaved edit.
              const now = savingTabId ? useRequestStore.getState().tabs.find((t) => t.tabId === savingTabId) : null;
              const cur = now ? contentOf(now) : mine;
              const shown = Object.fromEntries(Object.entries(kept).filter(([k]) => isEqual(cur[k] ?? '', mine[k] ?? '')));
              confirmSaved(data, { ...savedSnapshot, ...kept }, shown);
            }
            // Undo must not step back past the version this was saved over.
            if (savingTabId) { useRequestStore.getState().clearHistory(savingTabId); useConflictBanner.getState().drop(savingTabId); }
          };
          if (merge && !merge.clash.length) {
            await saveOver();
            const parts = merge.theirs.map((k) => CONFLICT_FIELDS[k] ?? k).join(', ');
            useToastStore.getState().addToast('success', parts ? `Your changes were saved together with a newer version by ${who} (${parts}).` : savedNote ?? 'Request saved', undefined, parts ? 'Request saved' : savedNote ? 'Saved' : undefined);
            return true;
          }
          const alsoKept = merge?.theirs.length ? ` Overwrite replaces only what is shown here; their other changes (${merge.theirs.map((k) => CONFLICT_FIELDS[k] ?? k).join(', ')}) are kept.` : '';

          setConfirmConfig({
            isOpen: true,
            title: 'Conflict detected',
            details: conflictDiff(theirs, mine, merge?.clash),
            message: `A newer version of this request exists on the server, updated by ${who} (last saved ${new Date(remoteReq.updatedAt).toLocaleString()}). Do you want to overwrite it?${alsoKept}`,
            confirmLabel: 'Overwrite',
            // CONFLICT-UX: or take the server version, after a confirm that the unsaved edits are discarded.
            extraAction: { label: 'Load server version', onClick: async () => {
              setConfirmConfig((c: any) => ({ ...c, isOpen: false }));
              if (!(await confirmDiscardEdits())) { keepConflict(); return; }
              if (savingTabId) useRequestStore.getState().takeServerVersion(savingTabId, serverFields(remoteReq));
              if (savingTabId) useConflictBanner.getState().drop(savingTabId);
            } },
            onConfirm: async () => {
              setConfirmConfig((c: any) => ({ ...c, isOpen: false }));
              try {
                await saveOver();
              } catch (e) {
                reportSaveFailure(e, savingTabId);
              }
            },
            onCancel: () => {
              setConfirmConfig((c: any) => ({ ...c, isOpen: false }));
              keepConflict();
            }
          });
          return false;
        }
        confirmSaved(res.data);
        if (!isAutoSave) useToastStore.getState().addToast('success', savedNote ?? 'Request saved', undefined, savedNote ? 'Saved' : undefined);
        return true;
      } catch (err) {
        if (!isAutoSave) reportSaveFailure(err, savingTabId);
        else markTabDirty(savingTabId);
      } finally {
        const left = (savesInFlight.get(inFlight) ?? 1) - 1;
        if (left) savesInFlight.set(inFlight, left);
        else savesInFlight.delete(inFlight);
      }
    } else if (!isAutoSave) {
      if (savedNote) useToastStore.getState().addToast('info', savedNote); // not saved yet: the Save dialog comes next
      setIsSaveModalOpen(true);
    }
    return false;
  };


  useSaveAndClose(activeRequest?.tabId, () => {
    if (!activeRequest?._id || !activeRequest.collectionId) closeAfterDialog.current = activeRequest?.tabId ?? null;
    return handleSaveClick();
  });

  useEffect(() => {
    const plain = () => handleSend(true);
    window.addEventListener('reqspace:send-without-wait', plain);
    return () => window.removeEventListener('reqspace:send-without-wait', plain);
  }, [activeRequest, handleSend]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const settings = useSettingsStore.getState().settings;

      const saveShortcut = settings.shortcuts?.save || 'ctrl+s';
      const sendShortcut = settings.shortcuts?.send || 'ctrl+enter';

      const matchShortcut = (shortcut: string) => matchesShortcut(e, shortcut);

      if (matchShortcut(saveShortcut) && saveShortcutClaimed()) return; // an open editor/modal saves itself
      if (matchShortcut(saveShortcut)) {
        e.preventDefault();
        handleSaveClick(false);
      }
      if (matchShortcut(sendShortcut)) {
        e.preventDefault();
        handleSend();
      }
      if (activeRequest?.settings?.schema && matchShortcut(settings.shortcuts?.validate || DEFAULT_SHORTCUTS.validate)) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('select-request-tab', { detail: 'Body' }));
        void runValidation('shortcut');
      }
    };
    // "Save the request" in a toast, and the save that follows the temporary files dialog (which has answered already).
    const onSaveEvent = (e: Event) => { const d = (e as CustomEvent).detail; void handleSaveClick(false, !!d?.tempsAnswered, d?.note); };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    window.addEventListener('reqspace:save-request', onSaveEvent);
    return () => { window.removeEventListener('keydown', handleKeyDown, { capture: true }); window.removeEventListener('reqspace:save-request', onSaveEvent); };
  }, [activeRequest, handleSaveClick, handleSend]);

  if (!activeRequest) return null;

  const handleTitleDoubleClick = () => {
    if (activeRequest._id && !canEditActive) return; // a viewer cannot rename
    setTitleDraft(activeRequest.name);
    setIsRenamingTitle(true);
  };

  const handleTitleSave = () => {
    if (titleDraft.trim()) {
      updateActiveRequest({ name: titleDraft.trim() });
    }
    setIsRenamingTitle(false);
  };

  const viewOnly = !!activeRequest._id && !canEditActive && !activeRequest.lostAccess;
  const isUnsaved = !activeRequest.collectionId || isUnsavedTab(activeRequest);
  const crumbs: { id: string; name: string; kind: 'collection' | 'folder' }[] = [];
  if (activeRequest.collectionId) {
    const col = crumbCollections.find(c => c._id === activeRequest.collectionId);
    if (col) crumbs.push({ id: col._id, name: col.name, kind: 'collection' });
    const chain: typeof crumbs = [];
    let fid: string | null | undefined = (activeRequest as any).folderId;
    for (let n = 0; fid && n < 20; n++) {
      const f = crumbFolders.find(x => x._id === fid);
      if (!f) break;
      chain.unshift({ id: f._id, name: f.name, kind: 'folder' });
      fid = f.parentFolderId;
    }
    crumbs.push(...chain);
  }
  const canFavorite = !!activeRequest._id && !!activeRequest.collectionId && (activeRequest.tabType ?? 'request') === 'request';
  const isFavorite = canFavorite && favIds.includes(activeRequest._id!);
  // Expands the tree down to the clicked segment and scrolls to it.
  const revealCrumb = (index: number) => {
    const target = crumbs[index];
    useCollectionStore.getState().openCollection(crumbs[0].id);
    revealState.open = new Set(crumbs.slice(1, index + 1).map(c => c.id));
    window.dispatchEvent(new Event('reveal-in-tree'));
    setTimeout(() => document.querySelector(`[data-testid="node-${CSS.escape(target.name)}"]`)?.scrollIntoView({ block: 'nearest' }), 50);
  };

  return (
    <>
      {/* Request Name + Unsaved Indicator */}
      <div className="flex items-center gap-1.5 px-4 pt-2 pb-1 bg-background border-b border-border min-w-0 max-sm:flex-wrap">
        {crumbs.length > 0 && (
          <nav aria-label="Breadcrumb" data-testid="request-breadcrumb" className="min-w-0">
            <ol className="flex items-center gap-1.5 min-w-0 text-sm text-text-muted">
              {crumbs.map((c, i) => (
                <li key={c.id} className={`flex items-center gap-1.5 min-w-0 ${c.kind === 'collection' ? 'md:max-[999px]:hidden' : ''}`}>
                  <button type="button" dir="auto" onClick={() => revealCrumb(i)} title={`Show ${c.name} in the tree`} className="truncate text-left max-w-[10rem] hover:text-text hover:underline rounded focus-visible:ring-1 focus-visible:ring-focus">{c.name}</button>
                  <span aria-hidden="true">/</span>
                </li>
              ))}
            </ol>
          </nav>
        )}
        {crumbs.length === 0 && !activeRequest.collectionId && (
          <span data-testid="request-breadcrumb-draft" className="text-sm text-text-muted shrink-0">Not saved to a collection /</span>
        )}
        {isRenamingTitle ? (
          <input
            autoFocus
            aria-label="Request name"
            className="text-sm font-medium text-text bg-surface border border-primary rounded px-2 py-0.5 outline-none min-w-0 w-48"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={handleTitleSave}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== 'Escape') return;
              e.preventDefault();
              if (e.key === 'Enter') handleTitleSave(); else setIsRenamingTitle(false);
              setTimeout(() => titleRef.current?.focus(), 0);
            }}
          />
        ) : (
          <button
            type="button"
            ref={titleRef}
            aria-current="page"
            dir="auto"
            className="text-sm font-medium text-text cursor-pointer hover:text-text select-none max-w-xs truncate text-left rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            onDoubleClick={handleTitleDoubleClick}
            onClick={(e) => { if (e.detail === 0) handleTitleDoubleClick(); }} /* Enter / Space; a mouse needs two clicks */
            onKeyDown={(e) => { if (e.key === 'F2') { e.preventDefault(); handleTitleDoubleClick(); } }}
            title={viewOnly ? undefined : 'Rename: double-click, Enter or F2'}
          >
            {activeRequest.name}
            {isUnsaved && <span role="img" aria-label="Unsaved" className="text-warning ml-0.5">●</span>}
          </button>
        )}
        {isUnsaved && !isRenamingTitle && (
          <span data-testid="unsaved-label" className="text-xs text-warning shrink-0 max-sm:hidden">Unsaved</span>
        )}
        {(activeRequest.tabType ?? 'request') === 'request' && (() => {
          // Descriptions: the first readable line next to the breadcrumb (opens the Description tab), or a way in for an editor.
          const summary = descriptionSummary(activeRequest.description);
          const canEditDesc = (canEditActive && !activeRequest.lostAccess) || !activeRequest._id;
          if (!summary && !canEditDesc) return null;
          return (
            <button type="button" data-testid={summary ? 'desc-summary' : 'desc-add'}
              onClick={() => openRequestDescription(activeRequest.tabId, !summary)}
              title={summary ? 'Open the description' : undefined}
              className={`flex items-center gap-1.5 min-w-0 max-w-[46%] ml-2 px-1.5 py-0.5 rounded text-sm hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus max-sm:max-w-full max-sm:ml-0 max-sm:basis-full max-sm:order-last ${summary ? 'text-text-muted hover:text-text' : 'text-primary-strong dark:text-primary'}`}>
              {summary ? <FileText size={14} aria-hidden="true" className="shrink-0" /> : <Plus size={14} aria-hidden="true" className="shrink-0" />}
              <span dir="auto" className="truncate">{summary || 'Add a description'}</span>
            </button>
          );
        })()}
        {canFavorite && (
          <button type="button" data-testid="request-favorite-btn" aria-pressed={isFavorite}
            title={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
            onClick={() => (isFavorite ? removeFavorite('request', favWsId, activeRequest._id!, activeRequest.name) : toggleFavorite('request', favWsId, activeRequest._id!))}
            className={`ml-auto shrink-0 inline-flex items-center gap-1 px-2 h-7 pointer-coarse:h-8 rounded text-xs hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus ${isFavorite ? 'text-text' : 'text-text-muted hover:text-text'}`}>
            <Star size={14} aria-hidden="true" className={isFavorite ? 'fill-current text-warning' : ''} />
            Favorite
          </button>
        )}
      </div>

      {/* URL Bar */}
      {/* The URL keeps at least 20rem; when the buttons do not fit beside it they wrap to one compact row below. */}
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 bg-background border-b border-border">
        <div data-testid="url-bar" className={`flex bg-background rounded-md border border-border-field flex-[1_1_20rem] min-w-0 overflow-hidden transition-colors focus-within:border-focus ${addressBorder(address.problem)}`}>
          <select
            data-testid="method-select"
            aria-label="HTTP method"
            className="bg-background px-3 py-2 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus border-r border-border-field text-text cursor-pointer hover:bg-hover"
            value={activeRequest.method}
            onChange={(e) => updateActiveRequest({ method: e.target.value })}
          >
            {METHODS.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
          <div className="relative flex-1 min-w-0 flex items-center">
            <VariableInput
              className="flex-1"
              data-testid="request-url-input"
              aria-label="Request URL"
              multilineOnFocus
              mono
              value={activeRequest.url}
              onChange={(val) => handleUrlChange(val)}
              onPaste={handleUrlPaste}
              onEnter={handleSend}
                            aria-describedby={`url-warning-${activeRequest.tabId}`}
              strongUndefined
              badPart={badInField(activeRequest.url, address.problem)}
              placeholder="Enter request URL"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 ml-auto min-w-0 max-w-full">
        <FindReplaceButton />

        {/* Code Gen Button */}
        <button type="button" data-testid="gen-code" onClick={() => setIsCodeGenOpen(true)} title="Code" className="inline-flex items-center gap-1.5 h-8 px-2 rounded text-sm text-text-muted hover:text-text hover:bg-hover max-sm:hidden">
          <Code2 size={16} aria-hidden="true" />
          <span>Code</span>
        </button>

        {/* Below sm the cookie / code / load-test actions live in this menu so Save and Send stay on one row. */}
        <div className="relative sm:hidden">
          <IconButton data-testid="url-more-btn" onClick={(e) => { const anchor = e.currentTarget; setMoreMenu((o) => (o ? null : anchor)); }} aria-haspopup="menu" aria-expanded={!!moreMenu} title="More actions" aria-label="More actions" className="text-text-muted">
            <MoreHorizontal size={16} />
          </IconButton>
          {moreMenu && (
            <Menu at={moreMenu} label="More actions" onClose={() => setMoreMenu(null)} items={[
              { testId: 'url-more-cookies', label: 'Cookies…', icon: <Cookie size={16} aria-hidden="true" />, onClick: () => setIsCookieModalOpen(true) },
              ...(findReplace ? [{ testId: 'url-more-find-replace', label: findReplace.label, icon: <Replace size={16} aria-hidden="true" />, onClick: findReplace.open }] : []),
              { testId: 'url-more-codegen', label: 'Code…', icon: <Code2 size={16} aria-hidden="true" />, onClick: () => setIsCodeGenOpen(true) },
              { testId: 'url-more-load-test', label: 'Load test', icon: <Activity size={16} aria-hidden="true" />, onClick: () => setIsLoadTestModalOpen(true) },
              ...(activeRequest.settings?.schema ? [{ testId: 'url-more-validate', label: 'Validate against WSDL', icon: <FileCheck2 size={16} aria-hidden="true" />, onClick: () => { window.dispatchEvent(new CustomEvent('select-request-tab', { detail: 'Body' })); void runValidation('menu'); } }] : []),
            ]} />
          )}
        </div>

        {/* Save Button Group (Only for Editors) */}
        {canEditActive && !activeRequest.lostAccess && (
          <div className="relative flex items-stretch">
            <div className="flex flex-1 items-stretch rounded-md border border-border divide-x divide-border transition-colors">
              <button
                data-testid="request-save-btn"
                onClick={() => handleSaveClick(false)}
                className="flex flex-1 items-center justify-center gap-1.5 px-3 h-8 pointer-coarse:h-11 text-sm font-medium text-text hover:bg-hover outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus rounded-l-md"
                title={isDirty ? 'Unsaved' : 'Save request'}
              >
                <Save size={16} />
                <span>Save</span>
                {isDirty && <span data-testid="save-dirty" role="img" aria-label="Unsaved" className="w-1.5 h-1.5 rounded-full bg-warning" />}
              </button>

              <button
                data-testid="request-save-menu-btn"
                onClick={(e) => { const anchor = e.currentTarget; setSaveMenu((o) => (o ? null : anchor)); }}
                aria-haspopup="menu"
                aria-expanded={!!saveMenu}
                aria-label="Save options"
                className="px-1.5 pointer-coarse:px-3 max-sm:px-3 h-8 pointer-coarse:h-11 flex items-center justify-center text-text hover:bg-hover outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus rounded-r-md"
                title="Save options"
              >
                <ChevronDown size={14} />
              </button>
            </div>

            {saveMenu && (
              <Menu at={saveMenu} label="Save options" alignRight onClose={() => setSaveMenu(null)} items={[
                { label: 'Save', kbd: formatShortcut('ctrl+s'), testId: 'save-menu-save', onClick: () => { void handleSaveClick(false); } },
                { label: 'Save as…', testId: 'save-menu-save-as', onClick: () => setIsSaveModalOpen(true) },
              ]} />
            )}
          </div>
        )}

        {/* Send Button */}
        <div className="flex gap-1">
          {sending ? (
            <button
              data-testid="request-cancel-btn"
              aria-label="Cancel sending"
              onClick={() => sending.abort()}
              className="bg-danger-strong text-white hover:bg-danger-strong-hover flex items-center justify-center gap-2 px-4 sm:px-6 h-8 pointer-coarse:h-11 rounded-md text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-danger focus-visible:ring-offset-1"
            >
              <Loader2 size={16} className="animate-spin" aria-hidden="true" />
              <span>Cancel</span>
            </button>
          ) : (
            <>
              <IconButton data-testid="load-test-open-btn" onClick={() => setIsLoadTestModalOpen(true)} title="Load test" aria-label="Load test" className="text-text-muted max-sm:hidden">
                <Activity size={16} />
              </IconButton>
              <button
                data-testid="request-send-btn"
                onClick={handleSend}
                className="flex items-center justify-center gap-2 px-4 sm:px-6 h-8 pointer-coarse:h-11 bg-primary-strong text-white rounded-md hover:bg-primary-strong-hover text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1"
              >
                <Play size={16} />
                Send
              </button>
            </>
          )}
        </div>
        </div>
      </div>
      <AddressWarning problem={address.problem} id={`url-warning-${activeRequest.tabId}`} raw={activeRequest.url} />

      {isSaveModalOpen && (
        <SaveRequestModal
          onSaved={() => { if (closeAfterDialog.current) closeIfSaved(closeAfterDialog.current); }}
          onClose={() => { closeAfterDialog.current = null; setIsSaveModalOpen(false); }}
        />
      )}
      {missing && (
        <MissingVariablesModal
          missing={missing}
          used={usedNames.current}
          collectionId={activeRequest.collectionId || ''}
          requestName={activeRequest.name}
          onCreated={() => { setMissing(null); sendAfterAsking(); }}
          onRunAnyway={() => {
            missing.forEach(m => IGNORED_MISSING.add(m.name));
            useToastStore.getState().addToast('info', `reqSpace will not ask about ${missing.map(m => m.name).join(', ')} again until you reload.`);
            setMissing(null);
            sendAfterAsking();
          }}
          onCancel={() => setMissing(null)}
        />
      )}
      {isLoadTestModalOpen && (
        <LoadTestModal onClose={() => setIsLoadTestModalOpen(false)} />
      )}
      {isCodeGenOpen && (
        <CodeGenModal onClose={() => setIsCodeGenOpen(false)} />
      )}
      {isCookieModalOpen && (
        <CookieManagerModal
          isOpen={isCookieModalOpen}
          onClose={() => setIsCookieModalOpen(false)}
          initialDomain={(() => {
            try {
              return new URL(activeRequest.url).hostname;
            } catch {
              return '';
            }
          })()}
        />
      )}
      {isViewerForkModalOpen && (
        <ViewerForkModal
          text={saveDeniedText(useAuthStore.getState().activeWorkspace?.myRole,
            useCollectionStore.getState().collections.find((c) => c._id === activeRequest.collectionId)?.name, activeRequest.lostAccess)}
          onClose={() => setIsViewerForkModalOpen(false)}
          onCopy={() => {
            const event = new CustomEvent('copy-to-workspace', { detail: { type: 'request', id: activeRequest._id, name: activeRequest.name } });
            window.dispatchEvent(event);
            setIsViewerForkModalOpen(false);
          }}
        />
      )}
      {confirmConfig.isOpen && (
        <ConfirmModal
          title={confirmConfig.title}
          message={confirmConfig.message}
          confirmLabel={confirmConfig.confirmLabel}
          testId={confirmConfig.testId}
          tone={confirmConfig.tone}
          extraAction={confirmConfig.extraAction}
          onConfirm={confirmConfig.onConfirm}
          onCancel={confirmConfig.onCancel}
        >
          {confirmConfig.details}
        </ConfirmModal>
      )}
    </>
  );
}
