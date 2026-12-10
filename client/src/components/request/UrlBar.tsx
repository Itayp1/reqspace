import type React from 'react';
import { withoutFileContent } from '../../utils/historySnapshot';
import { matchesShortcut, DEFAULT_SHORTCUTS } from '../../utils/shortcuts';
import { runValidation, afterResponse } from '../../validation/run';
import { useSampleStore } from '../../store/sampleStore';
import { saveShortcutClaimed } from '../../hooks/useSaveShortcut';
import { useState, useCallback, useEffect, useRef } from 'react';
import { useRequestStore } from '../../store/requestStore';
import { useAuthStore } from '../../store/authStore';
import { useConflictBanner, savedByLabel, serverFields } from '../../store/conflictStore';
import { confirmDiscardEdits } from '../../utils/dialog';
import { useCollectionStore, type Folder } from '../../store/collectionStore';
import { revealState } from '../collection/CollectionExplorer';
import { useConsoleStore } from '../../store/consoleStore';
import { useCookieStore } from '../../store/cookieStore';
import { useSettingsStore, getLocalProxyConfig, useFavoriteIds, toggleFavorite } from '../../store/settingsStore';
import { Save, Play, Code2, Cookie, Activity, ChevronDown, MoreHorizontal, FileCheck2, Star } from 'lucide-react';
import { VariableInput } from '../common/VariableInput';
import api from '../../api/axios';
import { IconButton } from '../ui/Button';
import { useSaveAndClose, closeIfSaved } from '../../hooks/useSaveAndClose';
import { SaveRequestModal } from './SaveRequestModal';
import { LoadTestModal } from './LoadTestModal';
import { CodeGenModal } from './CodeGenModal';
import { ConfirmModal } from '../common/ConfirmModal';
import { CookieManagerModal } from '../common/CookieManagerModal';
import type { KeyValueItem } from '../../store/requestStore';

import { binaryBody, filePart, missingFileKey } from '../../utils/fileBody';
import { bodyWithoutFiles } from '../../utils/historySnapshot';
import { waitForUploads } from '../../store/fileStore';
import { parseUrlParams } from '../../utils/urlParams';
import { resolveAllVariables, variableLookup } from '../../utils/variables';
import { applyRequestAuth, folderChainClosestFirst, resolveInheritedAuth } from '../../utils/requestAuth';
import { runPreRequestScript, runTestScript, diffRequestMods } from '../../utils/scripts';
import { stripJsonComments } from '../../utils/jsonComments';
import { toRequestPayload } from '../../utils/requestPayload';
import { useToastStore } from '../../store/toastStore';
import { notifyHistoryUpdated } from '../../utils/historySync';
import { useEnvironmentStore } from '../../store/environmentStore';
import { findMissingVariables, type MissingVariable } from '../../utils/missingVariables';
import { MissingVariablesModal } from '../collection/MissingVariablesModal';
import { isExtensionInstalled } from '../../transport/extension';
import { useExtensionStore } from '../../store/extensionStore';

function ViewerForkModal({ onClose, onCopy }: { onClose: () => void, onCopy: () => void }) {
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div data-testid="viewer-fork-modal" className="bg-background text-text rounded-lg shadow-xl w-[400px] max-w-[95vw] border border-border flex flex-col overflow-hidden">
        <div className="p-4 border-b border-border bg-surface">
          <h2 className="text-lg font-bold text-text">Permission Denied</h2>
        </div>
        <div className="p-4 text-sm text-text-muted">
          <p>You do not have permission to edit this workspace. Would you like to copy this request to your personal workspace?</p>
        </div>
        <div className="p-4 border-t border-border bg-surface flex justify-end gap-2">
          <button data-testid="viewer-fork-cancel" onClick={onClose} className="px-4 py-2 text-sm font-medium text-text-muted hover:text-text">Cancel</button>
          <button data-testid="viewer-fork-copy" onClick={onCopy} className="px-4 py-2 text-sm font-medium bg-primary-strong text-white rounded hover:bg-primary-strong-hover">Copy to my workspace</button>
        </div>
      </div>
    </div>
  );
}

const IGNORED_MISSING = new Set<string>();
const SHOWN_TRANSPORT_WARNINGS = new Set<string>();

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];

// ── URL ↔ Params Sync ─────────────────────────────────────────────────────────

function buildUrlWithParams(baseUrl: string, params: KeyValueItem[]): string {
  const hashIdx = baseUrl.indexOf('#');
  const hash = hashIdx === -1 ? '' : baseUrl.slice(hashIdx);
  baseUrl = hashIdx === -1 ? baseUrl : baseUrl.slice(0, hashIdx);
  const enabledParams = params.filter(p => p.enabled && p.key.trim());
  if (enabledParams.length === 0) {
    return baseUrl.split('?')[0] + hash;
  }
  const queryString = enabledParams
    .map(p => `${encodeURIComponent(p.key)}=${encodeURIComponent(p.value)}`)
    .join('&');
  return `${baseUrl.split('?')[0]}?${queryString}${hash}`;
}

// Headers the network layer adds itself; surfaced in the Console for debugging.
function withAutoHeaders(headers: Record<string, string>, body: unknown): Record<string, string> {
  if (body == null || body === '' || typeof body === 'object') return headers;
  if (Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) return headers;
  return { ...headers, 'Content-Length': String(new TextEncoder().encode(String(body)).length) };
}

// ── UrlBar ────────────────────────────────────────────────────────────────────

// A browser reports CORS, mixed-content, certificate and DNS failures all as the same
// opaque TypeError, so the message lists the likely causes and names the ones we can detect.
function conflictDiff(remote: any, local: any): React.ReactNode {
  const fmt = (r: any) => {
    const p: any = toRequestPayload(r);
    const hdrs = (p.headers || []).map((h: any) => `${h.key}: ${h.value}`).join('\n');
    const b = p.body;
    const body = !b || b.mode === 'none' ? '' : b.raw ?? JSON.stringify(b, null, 2);
    return { Method: p.method || '', URL: p.url || '', Headers: hdrs, Body: body };
  };
  const a = fmt(remote), b = fmt(local);
  const rows = (Object.keys(a) as (keyof typeof a)[]).filter(k => a[k] !== b[k]);
  if (!rows.length) return null;
  const cell = 'font-mono text-xs whitespace-pre-wrap break-all max-h-24 overflow-auto rounded border border-border bg-surface p-2';
  return (
    <div data-testid="conflict-diff" className="mb-6 -mt-2 flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 text-xs font-semibold text-text-muted"><span>On server</span><span>Your version</span></div>
      {rows.map(k => (
        <div key={k}>
          <div className="text-xs text-text-muted mb-1">{k}</div>
          <div className="grid grid-cols-2 gap-3"><pre className={cell}>{a[k] || '(empty)'}</pre><pre className={cell}>{b[k] || '(empty)'}</pre></div>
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

function describeNetworkError(url: string, corsBlocked = false): string {
  // An undefined {{variable}} is the cause, not the network: name it instead of listing CORS/SSL guesses.
  const undefinedVars = [...new Set([...url.matchAll(/\{\{\s*([^}$]+?)\s*\}\}/g)].map((m) => m[1]))];
  if (undefinedVars.length) {
    return [`Could not reach ${url}`, '', `Variable${undefinedVars.length > 1 ? 's' : ''} not defined in the current environment: ${undefinedVars.join(', ')}.`, 'Select an environment that defines it, or add it to Globals.'].join('\n');
  }
  const mixedContent = typeof window !== 'undefined' && window.location.protocol === 'https:' && /^http:\/\//i.test(url);
  const isHttps = /^https:\/\//i.test(url);
  if (corsBlocked) {
    const extension = (window as any).electron || isExtensionInstalled()
      ? 'The request was sent through the Desktop App / extension, so check the extension is allowed for this site.'
      : 'Extension not installed.\nInstall the reqSpace Transport extension (Get App button) to send requests to servers that block CORS.';
    return [`Blocked by CORS: ${url}`, '', `The server is reachable, but it does not allow requests from this web page (${window.location.origin}), so the browser blocked the response.`, '', extension, 'Alternatively, make the server send an Access-Control-Allow-Origin header for this origin.'].join('\n');
  }
  const out = [`Could not reach ${url}`, '', 'The request never left the browser.'];
  if (mixedContent) {
    out.push('', 'Mixed content: this app is served over HTTPS and the browser blocks requests to plain HTTP URLs. Use an HTTPS URL, or send the request with the Desktop App or Browser Extension.');
  }
  else if (/^http:\/\//i.test(url)) {
    out.push('', 'Mixed content: if this app is opened over HTTPS, the browser blocks requests to plain HTTP URLs like this one (it reports this as a generic network failure). Use an HTTPS URL, or send the request with the Desktop App or Browser Extension.');
  }
  if (isHttps) {
    out.push('', 'SSL/certificate error: for a self-signed or expired certificate the browser blocks the request and cannot say why. Hint: turn off "Verify SSL" in the request Settings (or Global Settings) to skip certificate validation - the web browser itself cannot honor it, so send the request with the Desktop App or Browser Extension.');
  }
  out.push('', 'Other likely causes: the server blocks cross-origin (CORS) requests, a wrong URL or DNS failure, no network, or an ad blocker. Install the browser extension to send requests to servers that block CORS.');
  return out.join('\n');
}

export function UrlBar() {
  const crumbCollections = useCollectionStore(st => st.collections);
  const crumbFolders = useCollectionStore(st => st.foldersByCollection);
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
  const [isSaveMenuOpen, setIsSaveMenuOpen] = useState(false);
  const saveMenuRef = useRef<HTMLDivElement>(null);
  const [isMoreMenuOpen, setIsMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isMoreMenuOpen) return;
    const away = (e: MouseEvent) => { if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) setIsMoreMenuOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setIsMoreMenuOpen(false); moreMenuRef.current?.querySelector<HTMLElement>('[data-testid="url-more-btn"]')?.focus(); } };
    moreMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [isMoreMenuOpen]);
  const [confirmConfig, setConfirmConfig] = useState<{ isOpen: boolean; title: string; message: string; confirmLabel: string; details?: React.ReactNode; extraAction?: { label: string; onClick: () => void }; onConfirm: () => void; onCancel: () => void }>({ isOpen: false, title: '', message: '', confirmLabel: '', onConfirm: () => {}, onCancel: () => {} });
  const [isLoadTestModalOpen, setIsLoadTestModalOpen] = useState(false);
  const [isCodeGenOpen, setIsCodeGenOpen] = useState(false);
  const [isCookieModalOpen, setIsCookieModalOpen] = useState(false);
  const [isRenamingTitle, setIsRenamingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [isViewerForkModalOpen, setIsViewerForkModalOpen] = useState(false);

  const isDirty = !!activeRequest?.isDirty;
  const sending = sendingTabs[activeRequest?.tabId ?? ''];

  useEffect(() => {
    if (!isSaveMenuOpen) return;
    const close = (e: MouseEvent) => {
      if (saveMenuRef.current && !saveMenuRef.current.contains(e.target as Node)) setIsSaveMenuOpen(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setIsSaveMenuOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [isSaveMenuOpen]);

  const handleUrlChange = useCallback((newUrl: string) => {
    if (!activeRequest) return;
    const parsedParams = parseUrlParams(newUrl);
    updateActiveRequest({ url: newUrl, params: parsedParams.length > 0 ? parsedParams : activeRequest.params });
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
  const handleSend = () => {
    // One Send per tab at a time (the shortcut reaches here while Cancel is showing).
    if (!activeRequest || useRequestStore.getState().sendingTabs[activeRequest.tabId!]) return;
    // A file row with nothing to send stops the Send; sending without the file would look like success.
    const missingKey = missingFileKey(activeRequest.body);
    if (missingKey !== null) {
      useToastStore.getState().addToast('error', `The file for "${missingKey}" was not saved. Choose it again, or turn the row off.`, undefined, 'Not sent');
      return;
    }
    const env = useEnvironmentStore.getState();
    const col = useCollectionStore.getState().collections.find(c => c._id === activeRequest.collectionId);
    const keys = [
      ...(env.globalEnvironment?.variables || []),
      ...(env.environments.find(e => e._id === env.activeEnvironmentId)?.variables || []),
      ...(col?.variables || []),
      ...env.userProfileVariables,
    ].map(v => v.key);
    const r: any = activeRequest;
    // Collection and folder scripts run before the request and may define variables it uses.
    const { foldersByCollection } = useCollectionStore.getState();
    const folders = (foldersByCollection[activeRequest.collectionId ?? ''] ?? []) as Folder[];
    const scripts = [col, ...folderChainClosestFirst(activeRequest.folderId, folders)]
      .map(g => ({ label: 'Parent', fields: { preRequestScript: g?.preRequestScript, testScript: g?.testScript } }));
    const found = findMissingVariables(
      [...scripts, { label: r.name || 'Request', fields: { url: r.url, params: r.params, headers: r.headers, auth: r.auth, body: r.body, preRequestScript: r.preRequestScript, testScript: r.testScript } }],
      keys,
      variableLookup(activeRequest.collectionId),
    ).filter(m => !IGNORED_MISSING.has(m.name));
    if (found.length) setMissing(found); else doSend();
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

      const { collections, foldersByCollection } = useCollectionStore.getState();
      // There's no flat top-level folders list — each bucket is keyed by
      // direct parent (a folder id for nested ones, else the collection id).
      const allFolders = Object.values(foldersByCollection).filter((v): v is Folder[] => Array.isArray(v)).flat();
      const colId = activeRequest.collectionId;
      const collection = collections.find(c => c._id === colId);

      const preScripts: string[] = [];
      const testScripts: string[] = [];

      if (collection) {
        if (collection.preRequestScript) preScripts.push(collection.preRequestScript);
        if (collection.testScript) testScripts.push(collection.testScript);
      }

      const requestFolders = [];
      let currFolderId = activeRequest.folderId;
      while (currFolderId) {
        const f = allFolders.find(f => f._id === currFolderId);
        if (f) {
          requestFolders.unshift(f);
          currFolderId = f.parentFolderId;
        } else {
          break;
        }
      }

      for (const f of requestFolders) {
        if (f.preRequestScript) preScripts.push(f.preRequestScript);
        if (f.testScript) testScripts.push(f.testScript);
      }

      if (activeRequest.preRequestScript) preScripts.push(activeRequest.preRequestScript);
      if (activeRequest.testScript) testScripts.push(activeRequest.testScript);

      // Local variables map spanning pre-request and test scripts
      const localVariables = new Map<string, string>();

      // 1. Run combined Pre-request script
      const rawBodyMode = activeRequest.body?.mode;
      const origRequest = {
        url: activeRequest.url,
        method: activeRequest.method,
        headers: (activeRequest.headers || []).reduce((acc: Record<string, string>, h: any) => {
          if (h.key && h.enabled) acc[h.key] = h.value;
          return acc;
        }, {}),
        body: rawBodyMode === 'raw' ? ((activeRequest.body as any)?.raw ?? '') : undefined,
        id: activeRequest._id, name: activeRequest.name, bodyDef: activeRequest.body, auth: activeRequest.auth,
      };
      const preResult = await runPreRequestScript(preScripts.join('\n\n'), colId, undefined, localVariables, origRequest, abortController.signal);

      // 2. Resolve all variables in URL, headers, and body
      // pm.request changes made by the pre-request script (F1.2)
      const mods = diffRequestMods(origRequest, preResult?.requestMods);
      const urlTemplate = mods.url ?? activeRequest.url;
      let resolvedUrl = resolveAllVariables(urlTemplate, colId, undefined, localVariables, { url: true });
      // Saved params the URL does not carry (no "?") would otherwise never be sent.
      if (!urlTemplate.includes('?')) {
        resolvedUrl = buildUrlWithParams(resolvedUrl, (activeRequest.params || []).map((p) => ({
          ...p,
          key: resolveAllVariables(p.key, colId, undefined, localVariables),
          value: resolveAllVariables(p.value, colId, undefined, localVariables),
        })));
      }
      let finalUrl = resolvedUrl;
      sentUrl = resolvedUrl;
      const reqMethod = mods?.method || activeRequest.method;
      const bodyMode = activeRequest.body?.mode;
      let requestBody: any = (activeRequest.body as any)?.[bodyMode as any] || '';
      if (bodyMode === 'raw' && (activeRequest.body?.rawLanguage ?? 'json') === 'json' && typeof requestBody === 'string') {
        requestBody = stripJsonComments(requestBody);
      }
      // Raw bodies carry {{vars}} too; urlencoded/form-data/graphql resolve per field below.
      if (bodyMode === 'raw' && typeof requestBody === 'string') {
        requestBody = resolveAllVariables(requestBody, colId, undefined, localVariables);
      }

      // Rows with the same header name (any case) are folded into one
      // comma-separated value (RFC 7230 s3.2.2) instead of the last one winning.
      let reqHeaders: Record<string, string> = (activeRequest.headers || []).reduce((acc: Record<string, string>, h: any) => {
        if (!h.key || !h.enabled) return acc;
        const value = resolveAllVariables(h.value, colId, undefined, localVariables);
        const existing = Object.keys(acc).find((k) => k.toLowerCase() === h.key.toLowerCase());
        if (existing) acc[existing] = `${acc[existing]}, ${value}`;
        else acc[h.key] = value;
        return acc;
      }, {});

      const sendCookies = useSettingsStore.getState().settings.sendCookies === true;
      const cookieVal = sendCookies ? useCookieStore.getState().getCookiesHeaderForUrl(resolvedUrl) : '';
      if (cookieVal && !reqHeaders['Cookie'] && !reqHeaders['cookie']) {
        reqHeaders['Cookie'] = cookieVal;
      }

      // Auth and body are independent. They used to share one else-if chain,
      // so a Bearer/Basic/API-key/OAuth request never encoded form-data,
      // urlencoded, or GraphQL.
      const auth = resolveInheritedAuth(activeRequest.auth, [...requestFolders].reverse(), collection);
      const appliedAuth = applyRequestAuth({
        auth,
        headers: reqHeaders,
        url: finalUrl,
        resolve: (value) => resolveAllVariables(value, colId, undefined, localVariables),
      });
      reqHeaders = appliedAuth.headers;
      finalUrl = appliedAuth.url;

      // The body mode decides the Content-Type; drop a differently-cased manual one so it cannot be sent twice.
      if (bodyMode === 'graphql' || bodyMode === 'urlencoded') {
        Object.keys(reqHeaders).filter((k) => k.toLowerCase() === 'content-type').forEach((k) => delete reqHeaders[k]);
      }
      if (bodyMode === 'graphql') {
        const query = resolveAllVariables(activeRequest.body?.graphql?.query || '', colId, undefined, localVariables);
        const varsStr = resolveAllVariables(activeRequest.body?.graphql?.variables || '{}', colId, undefined, localVariables);
        try {
          const variables = JSON.parse(varsStr);
          requestBody = JSON.stringify({ query, variables });
        } catch {
          requestBody = JSON.stringify({ query, variables: varsStr });
        }
        reqHeaders['Content-Type'] = 'application/json';
      } else if (bodyMode === 'urlencoded') {
        const params = new URLSearchParams();
        activeRequest.body?.urlencoded?.filter(i => i.enabled && i.key).forEach(i => {
          params.append(i.key, resolveAllVariables(i.value, colId, undefined, localVariables));
        });
        requestBody = params.toString();
        reqHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
      } else if (bodyMode === 'form-data') {
        const formDataPayload = [];
        for (const item of (activeRequest.body?.formData || [])) {
          if (!item.enabled || !item.key) continue;
          if (item.type === 'file') {
            formDataPayload.push(await filePart(item.key, item));
          } else {
            formDataPayload.push({ type: 'text', key: item.key, value: resolveAllVariables(item.value, colId, undefined, localVariables) });
          }
        }
        // The transport sets multipart/form-data with its own boundary; a manual Content-Type would break it.
        Object.keys(reqHeaders).filter((k) => k.toLowerCase() === 'content-type').forEach((k) => delete reqHeaders[k]);
        // No rows: send no body rather than a boundary-only multipart payload.
        requestBody = formDataPayload.length ? { _isFormData: true, items: formDataPayload } : undefined;
      } else if (bodyMode === 'binary') {
        requestBody = await binaryBody(activeRequest.body, reqHeaders);
      }

      // A raw body with no stored language is shown as JSON, so send it as JSON too.
      // Without this fetch() labels the string text/plain. A Content-Type the user set wins.
      if (bodyMode === 'raw' && (activeRequest.body?.rawLanguage ?? 'json') === 'json' && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-type')) {
        reqHeaders['Content-Type'] = 'application/json';
      }

      if (mods?.headers) {
        Object.entries(mods.headers).forEach(([k, v]) => {
          const ex = Object.keys(reqHeaders).find((hk) => hk.toLowerCase() === k.toLowerCase());
          if (ex) delete reqHeaders[ex];
          reqHeaders[k] = resolveAllVariables(String(v), colId, undefined, localVariables);
        });
      }
      mods.removedHeaders?.forEach((k) => {
        const ex = Object.keys(reqHeaders).find((hk) => hk.toLowerCase() === k.toLowerCase());
        if (ex) delete reqHeaders[ex];
      });
      if (mods?.body !== undefined && typeof requestBody === 'string' && bodyMode === 'raw') requestBody = mods.body;
      if (preResult?.headerWrites) {
        Object.entries(preResult.headerWrites).forEach(([k, v]) => {
          reqHeaders[k] = v;
        });
      }
      if (preResult?.removedHeaders) {
        preResult.removedHeaders.forEach((k) => {
          const keyToRemove = Object.keys(reqHeaders).find((hk) => hk.toLowerCase() === k.toLowerCase());
          if (keyToRemove) delete reqHeaders[keyToRemove];
        });
      }

      if (activeRequest.settings?.encodeUrl === true) {
        try { finalUrl = new URL(finalUrl).href; } catch { /* not an absolute URL: send as typed */ }
      }

      // name/rawUrl: restoring or saving from History must give back the {{variable}} form, not the resolved URL.
      sentSnapshot = { method: reqMethod, url: finalUrl, rawUrl: activeRequest.url, name: activeRequest.name, requestId: activeRequest._id, headers: reqHeaders, body: requestBody };
      const { sendRequest, getTransport, BrowserTransport, getBrowserTransportWarnings } = await import('../../transport');
      const reqPayload = {
        method: reqMethod,
        url: finalUrl,
        headers: reqHeaders,
        body: requestBody,
        // Per-request settings (Settings tab) override the global ones.
        followRedirects: activeRequest.settings?.followRedirects ?? useSettingsStore.getState().settings.followRedirects,
        verifySsl: activeRequest.settings?.verifySsl ?? useSettingsStore.getState().settings.verifySsl,
        timeout: activeRequest.settings?.timeout ?? useSettingsStore.getState().settings.timeout ?? 0,
        localProxy: getLocalProxyConfig(),
        signal: abortController.signal,
      };
      
      // A plain browser fetch() silently ignores forbidden headers, SSL
      // verification being off and proxy settings - say so instead.
      if (getTransport() instanceof BrowserTransport) {
        const warnings = getBrowserTransportWarnings(reqPayload);
        // "Verify SSL is off" is logged once until the Console is cleared; other warnings on every send.
        warnings.forEach((message) => {
          const dup = message.startsWith('"Verify SSL" is off') && useConsoleStore.getState().logs.some(l => l.type === 'warn' && l.message === message);
          if (!dup) useConsoleStore.getState().addLog({ type: 'warn', message });
        });
        // Toast each warning once per session; the Console still logs it on every send.
        // The "Verify SSL is off" warning only toasts when this request turned it off itself; the untouched global default stays in the Console.
        warnings.filter((m) => !SHOWN_TRANSPORT_WARNINGS.has(m) && (!m.startsWith('"Verify SSL" is off') || activeRequest.settings?.verifySsl === false)).forEach((message) => {
          SHOWN_TRANSPORT_WARNINGS.add(message);
          useToastStore.getState().addToast('info', message);
        });
      }

      const res = await sendRequest(reqPayload);
      // Capture Set-Cookie into the jar when the transport exposes it
      // (extension/desktop; a plain browser fetch() hides this header).
      useCookieStore.getState().storeSetCookies(finalUrl, (res.headers as any)?.['set-cookie'] ?? (res.headers as any)?.['Set-Cookie']);
      const endTime = Date.now();
      const responseTime = res.responseTime || (endTime - startTime);
      const responseBody = typeof res.body === 'string'
        ? res.body
        : JSON.stringify(res.body || res, null, 2);
      const isBase64 = !!res.isBase64;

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
      const scriptReturn = await runTestScript(testScripts.join('\n\n'), {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers || {},
        body: responseBody,
        time: responseTime,
      }, colId, undefined, localVariables, {
        ...origRequest, url: reqPayload.url, method: reqPayload.method, headers: reqPayload.headers,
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
        testResults,
        visualizerData,
      } as any);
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
        requestBody: typeof requestBody === 'string' ? requestBody : JSON.stringify(bodyWithoutFiles(requestBody), null, 2),
        responseHeaders: res.headers || {},
        responseBody,
      });
    } catch (err: any) {
      if (err.name === 'CanceledError' || err.message === 'canceled') {
        setResponseForTab(tabId, {
          status: 0,
          statusText: 'Canceled',
          headers: {},
          body: 'Request was canceled by user.',
          responseTime: Date.now() - startTime,
          size: 0,
        });
        return;
      }
      const isNetworkError = !err.response && err instanceof TypeError
        && /failed to fetch|networkerror|load failed/i.test(err.message);
      // Input the user must fix (e.g. empty URL) is not a server failure.
      const isClientError = err?.code === 'EMPTY_URL';
      const corsBlocked = isNetworkError && !/\{\{/.test(sentUrl) && await isCorsBlocked(sentUrl);
      // Without the extension a CORS block can only be fixed by installing it (or allowing this site): show how.
      if (corsBlocked && !(window as any).electron && !isExtensionInstalled()) {
        useExtensionStore.getState().setCorsFailed(true);
        useExtensionStore.getState().setShowDownloadModal(true);
      }
      const errorBody = err.response?.data
        ? JSON.stringify(err.response.data, null, 2)
        : isNetworkError
          ? describeNetworkError(sentUrl, corsBlocked)
          : err.message;
      setResponseForTab(tabId, {
        status: err.response?.status || ((isNetworkError || isClientError) ? 0 : 500),
        statusText: err.response?.statusText || (isNetworkError ? 'Network Error' : isClientError ? 'Invalid request' : 'Error'),
        headers: err.response?.headers || {},
        body: errorBody,
        responseTime: 0,
        size: 0,
      });

      // A request that never got a response is still part of the history,
      // recorded with status 0 so it reads as a network failure.
      recordHistory({
        responseBody: errorBody,
        responseStatus: err.response?.status || ((isNetworkError || isClientError) ? 0 : 500),
        responseStatusText: err.response?.statusText || (isNetworkError ? 'Network Error' : isClientError ? 'Invalid request' : 'Error'),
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
    console.error('Failed to update request', err);
    markTabDirty(tabId);
    const status = err?.response?.status;
    if (status === 403) {
      // Permission was downgraded: the axios interceptor already toasted the
      // reason; offer to keep the work as a copy in a workspace the user can edit.
      setIsViewerForkModalOpen(true);
    } else if (status === 404) {
      useToastStore.getState().addToast('error', 'This request no longer exists - it was deleted by someone else.');
      setConfirmConfig({
        isOpen: true,
        title: 'Request was deleted',
        message: 'This request was deleted on the server. Save your version as a new request?',
        confirmLabel: 'Save as new',
        onConfirm: () => { setConfirmConfig((c: any) => ({ ...c, isOpen: false })); setIsSaveModalOpen(true); },
        onCancel: () => setConfirmConfig((c: any) => ({ ...c, isOpen: false })),
      });
    } else {
      useToastStore.getState().addToast('error', `Save failed: ${err?.response?.data?.message || err?.message || 'unknown error'}`);
    }
  };

  // "Save and close" on a never-saved request: close its tab once the Save dialog saved it.
  const closeAfterDialog = useRef<string | null>(null);

  /** Resolves true only when the server has the changes. */
  const handleSaveClick = async (isAutoSave = false): Promise<boolean> => {
    if (!activeRequest) return false;
    const canSave = !activeWorkspace || ['editor', 'owner'].includes(activeWorkspace.myRole) || useAuthStore.getState().user?.isSuperAdmin;
    if (!canSave) {
      if (!isAutoSave) setIsViewerForkModalOpen(true);
      return false;
    }

    if (activeRequest.collectionId && activeRequest._id) {
      const savingTabId = activeRequest.tabId;
      try {
        // 1. Instant local DB save
        import('../../db').then(({ db }) => {
          if (activeRequest._id) db.requests.update(activeRequest._id, { ...activeRequest });
        });

        // Instant UI update; the last-saved reference moves only once the server has the save.
        markSaved(true);
        const savedSnapshot = activeRequest;
        const confirmSaved = (r: any) => {
          if (savingTabId) useRequestStore.getState().confirmSaved(savingTabId, savedSnapshot, {
            updatedAt: r.updatedAt, version: r.version, updatedBy: r.updatedBy ?? null, updatedBySession: r.updatedBySession ?? null, isConflicted: false,
          });
          import('../../db').then(({ db }) => {
            if (activeRequest._id) db.requests.update(activeRequest._id, { updatedAt: r.updatedAt, version: r.version });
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
          const who = savedByLabel(remoteReq, useAuthStore.getState().user?.id);
          // Cancel: the tab stays marked and its banner offers the server version later.
          const keepConflict = () => {
            updateActiveRequest({ isConflicted: true, isDirty: true }); // revert isDirty so user can decide
            if (savingTabId) useConflictBanner.getState().put(savingTabId, { by: who, server: remoteReq });
          };

          setConfirmConfig({
            isOpen: true,
            title: 'Conflict Detected',
            details: conflictDiff(remoteReq, updatePayload),
            message: `A newer version of this request exists on the server, updated by ${who} (last saved ${new Date(remoteReq.updatedAt).toLocaleString()}). Do you want to overwrite it?`,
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
                confirmSaved((await put(remoteReq.version)).data);
                // Undo must not step back past the version this overwrote.
                if (savingTabId) useRequestStore.getState().clearHistory(savingTabId);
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
        if (!isAutoSave) useToastStore.getState().addToast('success', 'Request saved');
        return true;
      } catch (err) {
        if (!isAutoSave) reportSaveFailure(err, savingTabId);
        else markTabDirty(savingTabId);
      }
    } else if (!isAutoSave) {
      setIsSaveModalOpen(true);
    }
    return false;
  };

  useSaveAndClose(activeRequest?.tabId, () => {
    if (!activeRequest?._id || !activeRequest.collectionId) closeAfterDialog.current = activeRequest?.tabId ?? null;
    return handleSaveClick();
  });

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
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [activeRequest, handleSaveClick, handleSend]);

  if (!activeRequest) return null;

  const handleTitleDoubleClick = () => {
    setTitleDraft(activeRequest.name);
    setIsRenamingTitle(true);
  };

  const handleTitleSave = () => {
    if (titleDraft.trim()) {
      updateActiveRequest({ name: titleDraft.trim() });
    }
    setIsRenamingTitle(false);
  };

  const isUnsaved = !activeRequest.collectionId || isDirty;
  const crumbs: { id: string; name: string; kind: 'collection' | 'folder' }[] = [];
  if (activeRequest.collectionId) {
    const col = crumbCollections.find(c => c._id === activeRequest.collectionId);
    if (col) crumbs.push({ id: col._id, name: col.name, kind: 'collection' });
    const folders = crumbFolders[activeRequest.collectionId];
    if (Array.isArray(folders)) {
      const chain: typeof crumbs = [];
      let fid: string | null | undefined = (activeRequest as any).folderId;
      for (let n = 0; fid && n < 20; n++) {
        const f = folders.find(x => x._id === fid);
        if (!f) break;
        chain.unshift({ id: f._id, name: f.name, kind: 'folder' });
        fid = f.parentFolderId;
      }
      crumbs.push(...chain);
    }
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
      <div className="flex items-center gap-1.5 px-4 pt-2 pb-1 bg-background border-b border-border min-w-0">
        {crumbs.length > 0 && (
          <nav aria-label="Breadcrumb" data-testid="request-breadcrumb" className="min-w-0">
            <ol className="flex items-center gap-1.5 min-w-0 text-sm text-text-muted">
              {crumbs.map((c, i) => (
                <li key={c.id} className="flex items-center gap-1.5 min-w-0">
                  <button type="button" dir="auto" onClick={() => revealCrumb(i)} title={`Show ${c.name} in the tree`} className="truncate text-left max-w-[10rem] hover:text-text hover:underline rounded focus-visible:ring-1 focus-visible:ring-primary">{c.name}</button>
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
            className="text-sm font-medium text-text bg-surface border border-primary rounded px-2 py-0.5 outline-none min-w-0 w-48"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={handleTitleSave}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleTitleSave();
              if (e.key === 'Escape') setIsRenamingTitle(false);
            }}
          />
        ) : (
          <span
            aria-current="page"
            dir="auto"
            className="text-sm font-medium text-text cursor-pointer hover:text-text select-none max-w-xs truncate text-left"
            onDoubleClick={handleTitleDoubleClick}
            title="Double-click to rename"
          >
            {activeRequest.name}
            {isUnsaved && <span className="text-warning ml-0.5">●</span>}
          </span>
        )}
        {isUnsaved && !isRenamingTitle && (
          <span className="text-xs text-text-muted shrink-0 max-sm:hidden">{activeRequest.collectionId ? 'Unsaved changes' : 'Unsaved'}</span>
        )}
        {canFavorite && (
          <button type="button" data-testid="request-favorite-btn" aria-pressed={isFavorite}
            title={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
            onClick={() => toggleFavorite('request', favWsId, activeRequest._id!)}
            className={`ml-auto shrink-0 inline-flex items-center gap-1 px-2 h-7 pointer-coarse:h-8 rounded text-xs hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary ${isFavorite ? 'text-text' : 'text-text-muted hover:text-text'}`}>
            <Star size={14} aria-hidden="true" className={isFavorite ? 'fill-current text-warning' : ''} />
            Favorite
          </button>
        )}
      </div>

      {/* URL Bar */}
      {/* The URL keeps at least 20rem; when the buttons do not fit beside it they wrap to one compact row below. */}
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 bg-background border-b border-border">
        <div className="flex bg-surface rounded-md border border-border flex-[1_1_20rem] min-w-0 overflow-hidden transition-colors focus-within:border-primary">
          <select
            data-testid="method-select"
            aria-label="HTTP method"
            className="bg-surface px-3 py-2 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary border-r border-border text-text cursor-pointer hover:bg-hover"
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
              readOnly={!!activeWorkspace && !['editor', 'owner'].includes(activeWorkspace.myRole) && !useAuthStore.getState().user?.isSuperAdmin}
              value={activeRequest.url}
              onChange={(val) => handleUrlChange(val)}
              onPaste={handleUrlPaste}
              onEnter={handleSend}
              placeholder="Enter request URL"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 ml-auto min-w-0 max-w-full">
        {/* Cookie Manager Button */}
        <IconButton onClick={() => setIsCookieModalOpen(true)} title="Manage Cookies" aria-label="Manage Cookies" className="text-text-muted max-sm:hidden">
          <Cookie size={16} />
        </IconButton>

        {/* Code Gen Button */}
        <IconButton data-testid="codegen-btn" onClick={() => setIsCodeGenOpen(true)} title="Code snippet" aria-label="Generate code" className="text-text-muted max-sm:hidden">
          <Code2 size={16} />
        </IconButton>

        {/* Below sm the cookie / code / load-test actions live in this menu so Save and Send stay on one row. */}
        <div ref={moreMenuRef} className="relative sm:hidden">
          <IconButton data-testid="url-more-btn" onClick={() => setIsMoreMenuOpen(o => !o)} aria-haspopup="menu" aria-expanded={isMoreMenuOpen} title="More actions" aria-label="More actions" className="text-text-muted">
            <MoreHorizontal size={16} />
          </IconButton>
          {isMoreMenuOpen && (
            <div role="menu" aria-label="More actions" className="absolute left-0 top-full mt-1 z-50 min-w-[160px] bg-surface border border-border rounded shadow-xl py-1"
              onKeyDown={e => {
                const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
                const i = items.indexOf(document.activeElement as HTMLElement);
                const go = (n: number) => { e.preventDefault(); items[(n + items.length) % items.length]?.focus(); };
                if (e.key === 'ArrowDown') go(i + 1);
                else if (e.key === 'ArrowUp') go(i - 1);
                else if (e.key === 'Home') go(0);
                else if (e.key === 'End') go(items.length - 1);
              }}>
              {[
                { id: 'url-more-cookies', label: 'Cookies', icon: <Cookie size={16} />, run: () => setIsCookieModalOpen(true) },
                { id: 'url-more-codegen', label: 'Code snippet', icon: <Code2 size={16} />, run: () => setIsCodeGenOpen(true) },
                { id: 'url-more-load-test', label: 'Load test', icon: <Activity size={16} />, run: () => setIsLoadTestModalOpen(true) },
                ...(activeRequest.settings?.schema ? [{ id: 'url-more-validate', label: 'Validate against WSDL', icon: <FileCheck2 size={16} />, run: () => { window.dispatchEvent(new CustomEvent('select-request-tab', { detail: 'Body' })); void runValidation('menu'); } }] : []),
              ].map(it => (
                <button key={it.id} role="menuitem" data-testid={it.id} className="w-full flex items-center gap-2 text-left px-3 py-2.5 text-sm text-text hover:bg-hover" onClick={() => { setIsMoreMenuOpen(false); it.run(); }}>
                  {it.icon}{it.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Save Button Group (Only for Editors) */}
        {(!activeWorkspace || ['editor', 'owner'].includes(activeWorkspace.myRole) || useAuthStore.getState().user?.isSuperAdmin) && (
          <div ref={saveMenuRef} className="relative flex items-stretch">
            <div className={`flex flex-1 items-stretch rounded-md border divide-x transition-colors ${isDirty ? 'border-warning divide-warning' : 'border-border divide-border'}`}>
              <button
                data-testid="request-save-btn"
                onClick={() => handleSaveClick(false)}
                className={`flex flex-1 items-center justify-center gap-1.5 px-3 h-8 pointer-coarse:h-11 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary rounded-l-md ${
                  isDirty
                    ? 'text-warning hover:bg-warning-subtle'
                    : 'text-text hover:bg-hover'
                }`}
                title="Save request"
              >
                <Save size={16} />
                <span>Save</span>
              </button>

              <button
                data-testid="request-save-menu-btn"
                onClick={() => setIsSaveMenuOpen(o => !o)}
                aria-haspopup="menu"
                aria-expanded={isSaveMenuOpen}
                aria-label="Save options"
                className={`px-1.5 pointer-coarse:px-3 max-sm:px-3 h-8 pointer-coarse:h-11 flex items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary rounded-r-md ${
                  isDirty
                    ? 'text-warning hover:bg-warning-subtle'
                    : 'text-text hover:bg-hover'
                }`}
                title="Save options"
              >
                <ChevronDown size={14} />
              </button>
            </div>

            {isSaveMenuOpen && (
              <div role="menu" className="absolute right-0 top-full mt-1 z-50 min-w-[140px] bg-surface border border-border rounded shadow-xl py-1">
                <button
                  role="menuitem"
                  data-testid="save-menu-save"
                  className="w-full text-left px-3 py-2 text-sm text-text hover:bg-hover"
                  onClick={() => { setIsSaveMenuOpen(false); handleSaveClick(false); }}
                >
                  Save
                </button>
                <button
                  role="menuitem"
                  data-testid="save-menu-save-as"
                  className="w-full text-left px-3 py-2 text-sm text-text hover:bg-hover"
                  onClick={() => { setIsSaveMenuOpen(false); setIsSaveModalOpen(true); }}
                >
                  Save As...
                </button>
              </div>
            )}
          </div>
        )}

        {/* Send Button */}
        <div className="flex gap-1">
          {sending ? (
            <button
              onClick={() => sending.abort()}
              className="bg-danger text-white hover:opacity-90 flex items-center justify-center gap-2 px-4 sm:px-6 h-8 pointer-coarse:h-11 rounded-md text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-danger focus-visible:ring-offset-1"
            >
              <Activity size={16} className="opacity-0" />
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
                className="flex items-center justify-center gap-2 px-4 sm:px-6 h-8 pointer-coarse:h-11 bg-primary-strong text-white rounded-md hover:bg-primary-strong-hover text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1"
              >
                <Play size={16} />
                Send
              </button>
            </>
          )}
        </div>
        </div>
      </div>

      {isSaveModalOpen && (
        <SaveRequestModal
          onSaved={() => { if (closeAfterDialog.current) closeIfSaved(closeAfterDialog.current); }}
          onClose={() => { closeAfterDialog.current = null; setIsSaveModalOpen(false); }}
        />
      )}
      {missing && (
        <MissingVariablesModal
          missing={missing}
          collectionId={activeRequest.collectionId || ''}
          onCreated={() => { setMissing(null); doSend(); }}
          onRunAnyway={() => { missing.forEach(m => IGNORED_MISSING.add(m.name)); setMissing(null); doSend(); }}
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
