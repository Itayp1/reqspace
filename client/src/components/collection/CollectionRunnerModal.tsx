import { prepareRequest, scriptChain, scriptRequest } from '../../utils/prepareRequest';
import { appRequestContext } from '../../utils/appRequestContext';
import { useCookieStore } from '../../store/cookieStore';
import { bodyWithoutFiles, typedBody, typedCredentials } from '../../utils/historySnapshot';
import { folderChainClosestFirst, resolveInheritedAuth } from '../../utils/requestAuth';
import React, { useState, useEffect, useRef } from 'react';
import { ModalOverlay } from '../common/ModalOverlay';
import { ConfirmModal } from '../common/ConfirmModal';
import { askScriptHost, takeBlockedHosts, useScriptHostStore } from '../../store/scriptHostStore';
import { RunnerBlockedNote, openScriptHosts } from '../script/ScriptHostNotes';
import { activeWait, planWait, startWait, uncheckedView, waitSupport, type WaitSession } from '../../utils/kafkaWaitRun';
import { CONNECT_FAILED, waitLine, waitTest } from '../../utils/kafkaWait';
import { scriptHostChangeBlocked } from '../../utils/scriptHost';
import { useEscape } from '../../hooks/useEscape';
import { X, Play, CheckCircle, XCircle, Loader2, RotateCcw, ChevronDown, ChevronRight, Square } from 'lucide-react';
import { resolveText, varMap, scopeValues } from '../../utils/varScopes';
import { scopeLists } from '../../utils/variables';
import { useEnvironmentStore } from '../../store/environmentStore';
import { askRun, useAskStore } from '../../store/askStore';
import { envLine } from '../../utils/envSettings';
import { EnvRunNote } from '../environment/EnvMark';
import { attachedEnvironments } from '../../utils/collectionEnvironments';
import { variableLookup, resolveAllVariables } from '../../utils/variables';
import { runPreRequestScript, runTestScript, diffRequestMods, hostFromScript, beforeScriptWrites } from '../../utils/scripts';
import { useCollectionStore, type Folder } from '../../store/collectionStore';
import { sendRequest, EXTENSION_NOT_INSTALLED_ERROR } from '../../transport';
import { useExtensionStore } from '../../store/extensionStore';
import api from '../../api/axios';
import type { ApiRequest } from '../../store/collectionStore';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import { notifyHistoryUpdated } from '../../utils/historySync';
import { findMissingVariables, type MissingVariable } from '../../utils/missingVariables';
import { MissingVariablesModal } from './MissingVariablesModal';
import { RunExportMenu } from './RunExportMenu';
import { RunnerCliPanel } from './RunnerCliPanel';
import { MAX_ITERATIONS, parseDataFile, iterationsNote, noDataRowsNote, dataFileProblem } from '../../utils/dataFile';
import { formatXml } from '../../validation/soap';
import { capBody, connectionError, failedRows, truncatedNote, formatReport, inTreeOrder, jumpIndex, reportFileName, requestPassed, type ReportKind, type RunDetails, type RunResult, type RunTest } from '../../utils/runReport';

/** A response body as the response pane shows it in Pretty: indented JSON or XML; anything else (or a cut body) as is. */
function prettyBody(body: string, headers: Record<string, string | string[]> = {}): string {
  const typeKey = Object.keys(headers).find(k => k.toLowerCase() === 'content-type');
  const type = String(typeKey ? headers[typeKey] : '').toLowerCase();
  const start = body.trimStart()[0];
  if (type.includes('json') || start === '{' || start === '[') {
    try { return JSON.stringify(JSON.parse(body), null, 2); } catch { return body; }
  }
  if (type.includes('xml') || type.includes('html') || start === '<') {
    try { return formatXml(body); } catch { return body; }
  }
  return body;
}

const detailHeading = 'font-semibold text-text mb-1';
const detailPre = 'max-h-72 overflow-auto whitespace-pre-wrap break-all rounded border border-border bg-background p-2 font-mono text-text';

function HeaderList({ title, headers, testId }: { title: string; headers: Record<string, string | string[]>; testId: string }) {
  const entries = Object.entries(headers);
  return (
    <section data-testid={testId}>
      <h4 className={detailHeading}>{title}</h4>
      {entries.length === 0 ? <p className="text-text-muted">None</p> : (
        <dl dir="ltr" className="grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-3 gap-y-0.5 font-mono">
          {entries.map(([k, v]) => (
            <React.Fragment key={k}>
              <dt className="text-text-muted break-all">{k}</dt>
              <dd className="text-text break-all">{Array.isArray(v) ? v.join(', ') : String(v)}</dd>
            </React.Fragment>
          ))}
        </dl>
      )}
    </section>
  );
}

/** A result row opened: what was actually sent (variables resolved) and received, and the tests. */
function RunRowDetails({ result }: { result: RunResult }) {
  const d = result.details;
  const body = React.useMemo(() => (d?.responseBody ? prettyBody(d.responseBody, d.responseHeaders) : ''), [d]);
  return (
    <div data-testid="collection-runner-row-details" className="p-3 pl-6 bg-surface text-xs space-y-3">
      {d
        ? <div data-testid="runner-details-url" dir="ltr" className="font-mono break-all text-text"><b>{d.method}</b> {d.url}</div>
        : <p className="text-text-muted">The request was not sent.</p>}
      <p className="text-text-muted">
        {result.status === 0 ? result.statusText : `Status ${result.status}${result.statusText ? ` ${result.statusText}` : ''}`} · {result.time} ms
        {d?.size !== undefined && ` · ${d.size < 1024 ? `${d.size} B` : `${(d.size / 1024).toFixed(1)} KB`}`}
      </p>
      {(!!result.tests?.length || result.error) && (
        <section data-testid="runner-details-tests">
          <h4 className={detailHeading}>Tests</h4>
          <ul className="space-y-0.5">
            {result.tests?.map((t, i) => (
              <li key={i} className={t.skipped ? 'text-text-muted' : t.passed ? 'text-success' : 'text-danger'}>
                {t.skipped ? 'Not checked' : t.passed ? 'Passed' : 'Failed'}: <bdi>{t.name}</bdi>{t.error && <span className="text-text-muted"> {t.error}</span>}
              </li>
            ))}
            {result.error && <li className="text-danger">Error: <span className="text-text-muted">{result.error}</span></li>}
          </ul>
        </section>
      )}
      {d && <HeaderList title="Request headers" headers={d.requestHeaders} testId="runner-details-request-headers" />}
      {d?.requestBody && (
        <section>
          <h4 className={detailHeading}>Request body</h4>
          {d.requestTruncated && <p data-testid="runner-details-request-truncated" className="text-warning mb-1">{truncatedNote(d.requestSize || 0)}</p>}
          <pre dir="ltr" className={detailPre}>{d.requestBody}</pre>
        </section>
      )}
      {d?.responseHeaders && <HeaderList title="Response headers" headers={d.responseHeaders} testId="runner-details-response-headers" />}
      {d?.responseBody !== undefined && (
        <section>
          <h4 className={detailHeading}>Response body</h4>
          {d.responseTruncated && <p data-testid="runner-details-truncated" className="text-warning mb-1">{truncatedNote(d.size || 0)}</p>}
          {d.responseBody ? <pre dir="ltr" data-testid="runner-details-body" className={detailPre}>{body}</pre> : <p className="text-text-muted">Empty</p>}
        </section>
      )}
    </div>
  );
}

/** The setup of a run, so Rerun failed and a reopened runner show and use the same one. */
interface LastRun { runList: ApiRequest[]; data: Record<string, any>[]; dataName: string; iterations: number; envId: string }

/** The last finished run per collection, kept until the page reloads so closing and reopening the runner shows it again. */
interface SavedRun { results: RunResult[]; stopped: boolean; rerunRows: number[] | null; last: LastRun | null }
const savedRuns = new Map<string, SavedRun>();

interface CollectionRunnerModalProps {
  collectionId: string;
  collectionName: string;
  /** "Run folder…": only this folder's requests (sub-folders included), with results of its own (UX-K4). */
  folder?: { id: string; name: string };
  onClose: () => void;
}

const SELECT_BUTTON = 'px-3 py-1 pointer-coarse:py-2 rounded border border-border text-text hover:bg-surface disabled:opacity-50';

export const CollectionRunnerModal: React.FC<CollectionRunnerModalProps> = ({
  collectionId,
  collectionName,
  folder,
  onClose,
}) => {
  const runKey = folder?.id ?? collectionId;
  const environments = useEnvironmentStore(s => s.environments);
  // The runner's environment is for the run only: it is the active one while the run goes (so {{vars}} and
  // pm.environment writes use it), and the app's own choice comes back when the run ends.
  // Starts on the collection's default environment (collection-environment-spec), else the active one.
  const runCollection = useCollectionStore(s => s.collections.find(c => c._id === collectionId));
  const attachedEnvs = attachedEnvironments(runCollection, environments);
  const [runEnvId, setRunEnvId] = useState(() => (savedRuns.get(runKey)?.last?.envId && useEnvironmentStore.getState().environments.some(e => e._id === savedRuns.get(runKey)!.last!.envId) ? savedRuns.get(runKey)!.last!.envId : '') || attachedEnvironments(useCollectionStore.getState().collections.find(c => c._id === collectionId), useEnvironmentStore.getState().environments)[0]?._id || useEnvironmentStore.getState().activeEnvironmentId || '');
  const runEnvironment = environments.find(e => e._id === runEnvId);
  const appEnv = useRef<{ app: string | null; run: string | null } | null>(null);
  const applyRunEnv = (envId = runEnvId) => {
    const app = appEnv.current ? appEnv.current.app : useEnvironmentStore.getState().activeEnvironmentId;
    appEnv.current = { app, run: envId || null };
    useEnvironmentStore.setState({ activeEnvironmentId: envId || null });
  };
  const restoreAppEnv = () => {
    const saved = appEnv.current;
    appEnv.current = null;
    // Unless the user (or the dialog) picked another environment meanwhile.
    if (saved && useEnvironmentStore.getState().activeEnvironmentId === saved.run) useEnvironmentStore.setState({ activeEnvironmentId: saved.app });
  };
  // However the runner goes away, no more requests are sent.
  const closedRef = useRef(false);
  useEffect(() => {
    closedRef.current = false;
    return () => { closedRef.current = true; stopRun(); restoreAppEnv(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const { setShowDownloadModal } = useExtensionStore();

  // Fetched directly rather than read from the collection tree's store: that
  // store only holds whatever folders the user has actually expanded in the
  // sidebar, so it can't be relied on to have every request in the
  // collection (especially ones nested in folders never opened).
  const [collectionRequests, setCollectionRequests] = useState<ApiRequest[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'error' | 'ok'>('loading');
  const loadRequests = () => {
    setLoadState('loading');
    // In the order of the sidebar (EXPLORE-R2-RUN-ORDER), not a flat sort on the per-folder order.
    Promise.all([api.get(`/collections/${collectionId}/requests`), api.get(`/collections/${collectionId}/folders`).catch(() => ({ data: [] }))])
      .then(([r, f]) => {
        const all: Folder[] = Array.isArray(f.data) ? f.data : [];
        const inside = new Set(folder ? [folder.id] : []);
        for (let size = -1; size !== inside.size;) { size = inside.size; all.forEach((x) => { if (x.parentFolderId && inside.has(x.parentFolderId)) inside.add(x._id); }); }
        const ordered = inTreeOrder(r.data as ApiRequest[], all);
        setCollectionRequests(folder ? ordered.filter((x) => !!x.folderId && inside.has(x.folderId)) : ordered);
        setLoadState('ok');
      })
      .catch(() => setLoadState('error'));
  };
  useEffect(loadRequests, [collectionId, folder?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const [isRunning, setIsRunning] = useState(false);
  // Closing mid-run would hide requests that are still being sent: ask first, also before a reload.
  const [askStop, setAskStop] = useState(false);
  const requestClose = () => { if (isRunning) setAskStop(true); else onClose(); };
  useEscape(requestClose);
  useEffect(() => {
    if (!isRunning) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [isRunning]);
  // A ref, not state: the run loop's `await`s mean it keeps executing across
  // several ticks, and it needs to see a Stop click immediately on its next
  // iteration check rather than waiting for a re-render to read fresh state.
  const stopRequestedRef = useRef(false);
  const [results, setResults] = useState<RunResult[]>(() => savedRuns.get(runKey)?.results ?? []);
  const [delayText, setDelayText] = useState('0');
  const [iterationsText, setIterationsText] = useState(() => String(savedRuns.get(runKey)?.last?.iterations ?? 1));
  const [bail, setBail] = useState(false); // Stop on first failure
  const [dataArray, setDataArray] = useState<Record<string, any>[]>(() => savedRuns.get(runKey)?.last?.data ?? []);
  const [dataFileName, setDataFileName] = useState(() => savedRuns.get(runKey)?.last?.dataName ?? '');
  const [dataFileError, setDataFileError] = useState('');
  const [dataInputKey, setDataInputKey] = useState(0);
  const [iterationsSetNote, setIterationsSetNote] = useState(''); // a data file replaced the typed iterations
  // Requests the user un-ticked; everything else (including later additions) runs.
  const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set());
  const abortRef = useRef<AbortController | null>(null);
  const [showCli, setShowCli] = useState(false);

  const iterationsTextRef = useRef(iterationsText);
  iterationsTextRef.current = iterationsText;
  const iterations = Number(iterationsText);
  const iterationsValid = /^\d+$/.test(iterationsText.trim()) && iterations >= 1 && iterations <= MAX_ITERATIONS;
  const delayMs = Number(delayText);
  const delayValid = /^\d+$/.test(delayText.trim());
  const runnable = collectionRequests.filter(r => !excludedIds.has(r._id));

  const toggleExcluded = (id: string) => setExcludedIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const clearDataFile = () => {
    setDataArray([]);
    setDataFileName('');
    setDataFileError('');
    setIterationsText('1');
    setIterationsSetNote('');
    setDataInputKey(k => k + 1);
  };

  const exportResults = (kind: ReportKind) => {
    // The setup of the run the results come from, not the runner's current picks (those may have changed since).
    const last = lastRunRef.current;
    const environment = last ? environments.find(e => e._id === last.envId)?.name : undefined;
    const report = { collection: folder ? `${collectionName} › ${folder.name}` : collectionName, exportedAt: new Date().toISOString(), environment, dataFile: last?.dataName || undefined, iterations: last?.iterations ?? iterations, results };
    const type = { html: 'text/html', junit: 'application/xml', json: 'application/json' }[kind];
    const url = URL.createObjectURL(new Blob([formatReport(report, kind)], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = reportFileName(folder ? `${collectionName} ${folder.name}` : collectionName, kind);
    a.click();
    URL.revokeObjectURL(url);
  };

  const stopRun = () => {
    stopRequestedRef.current = true;
    abortRef.current?.abort();
  };

  // Same as a normal Send: one history row per executed request, unless the
  // user turned "Save request history" off.
  const recordRunnerHistory = (snapshot: Record<string, unknown>, payload: Record<string, unknown>) => {
    const workspaceId = useAuthStore.getState().activeWorkspace?._id;
    if (useSettingsStore.getState().settings.saveHistory === false || !workspaceId) return;
    api.post(`/workspaces/${workspaceId}/history`, { requestSnapshot: snapshot, testResults: [], ...payload })
      .then(() => notifyHistoryUpdated())
      .catch(err => console.error('Failed to save history', err));
  };

  const [missing, setMissing] = useState<MissingVariable[] | null>(null);
  const usedNames = useRef<string[]>([]); // every variable the run uses, so the dialog never offers an environment that loses one

  // Before running: names used by the run that no scope has a record for open the Missing Variables dialog.
  const runAll = async () => {
    if (runnable.length === 0 || !iterationsValid || !delayValid || dataFileError) return;
    applyRunEnv();
    let folders: Folder[] = [];
    try {
      const folderRes = await api.get(`/collections/${collectionId}/folders`);
      folders = Array.isArray(folderRes.data) ? folderRes.data : [];
    } catch { /* checked without folder-level fields */ }
    const env = useEnvironmentStore.getState();
    const collection = useCollectionStore.getState().collections.find(c => c._id === collectionId);
    const keys = [
      ...(env.globalEnvironment?.variables || []),
      ...(env.environments.find(e => e._id === env.activeEnvironmentId)?.variables || []),
      ...(collection?.variables || []),
      ...env.userProfileVariables,
    ].map(v => v.key);
    for (const row of dataArray) keys.push(...Object.keys(row));
    const pick = (o: any, ...f: string[]) => Object.fromEntries(f.map(k => [k, o?.[k]]));
    const sources = [
      { label: 'Collection', fields: pick(collection, 'auth', 'preRequestScript', 'testScript') },
      ...folders.map(f => ({ label: `Folder ${f.name}`, fields: pick(f, 'auth', 'preRequestScript', 'testScript') })),
      ...runnable.map(r => ({ label: r.name, fields: pick(r, 'url', 'params', 'headers', 'auth', 'body', 'preRequestScript', 'testScript') })),
    ];
    const found = findMissingVariables(sources, keys, variableLookup(collectionId));
    usedNames.current = findMissingVariables(sources, [], variableLookup(collectionId)).map(m => m.name);
    if (closedRef.current) return;
    if (found.length) setMissing(found); else startRun();
  };

  // A run never stops to ask about a script host: a host that is not on the list is blocked (spec: script-allowed-hosts).
  useEffect(() => {
    useScriptHostStore.setState({ prompts: !isRunning });
    return () => useScriptHostStore.setState({ prompts: true });
  }, [isRunning]);

  const startRun = async () => {
    // A second Run while the question is open changes nothing (the first one puts the app's environment back).
    if (useAskStore.getState().question) return;
    try {
      // Asked once, before anything runs, by the environment the run is about to use.
      if (!(await askRun(useEnvironmentStore.getState().activeEnvironmentId, runnable, iterations)) || closedRef.current) return;
      await runLoop();
    } finally { restoreAppEnv(); }
  };

  // What the last run used, so Rerun failed runs those rows the same way (requests, data rows, environment).
  const lastRunRef = useRef<LastRun | null>(savedRuns.get(runKey)?.last ?? null);
  const [currentRow, setCurrentRow] = useState(-1);
  // The last full run ended early (Stop, Stop on first failure): rows without a result never ran, also during a rerun.
  const [stopped, setStopped] = useState(() => savedRuns.get(runKey)?.stopped ?? false);
  // The rows the last Rerun failed took, for its summary line.
  const [rerunRows, setRerunRows] = useState<number[] | null>(() => savedRuns.get(runKey)?.rerunRows ?? null);
  // Keep the finished run for when the runner is opened again.
  useEffect(() => {
    if (isRunning) return;
    if (results.length) savedRuns.set(runKey, { results, stopped, rerunRows, last: lastRunRef.current });
    else savedRuns.delete(runKey);
  }, [isRunning, results, stopped, rerunRows, runKey]);
  const [noExtension, setNoExtension] = useState(false); // the run could not send at all
  const [openRow, setOpenRow] = useState<number | null>(null); // the result row whose details are open

  interface RunCtx { collection: any; folders: Folder[]; localVariables: Map<string, string>; abortController: AbortController }

  const beginRun = async (): Promise<RunCtx> => {
    const abortController = new AbortController();
    abortRef.current = abortController;
    stopRequestedRef.current = false;
    setAskStop(false);
    setIsRunning(true);
    setNoExtension(false);
    const collection = useCollectionStore.getState().collections.find(c => c._id === collectionId);
    let folders: Folder[] = [];
    try {
      const folderRes = await api.get(`/collections/${collectionId}/folders`);
      folders = Array.isArray(folderRes.data) ? folderRes.data : [];
    } catch {
      folders = [];
    }
    return { collection, folders, localVariables: new Map<string, string>(), abortController };
  };

  /** The delay between two requests; Stop ends it at once. */
  const pause = (signal: AbortSignal) => new Promise<void>(resolve => {
    const timer = setTimeout(resolve, delayMs);
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });

  /**
   * Runs one request into result row `rowIdx`. `halt`: the run ends here (Stop, Stop on first failure, or no
   * extension); otherwise `next` is what setNextRequest asked for.
   */
  const runOne = async (req: any, iterationData: Record<string, any>, rowIdx: number, ctx: RunCtx, info: { iteration: number; iterationCount: number }): Promise<{ halt: true } | { halt: false; next: string | null | undefined }> => {
    const { collection, folders, localVariables, abortController } = ctx;
    const startTime = Date.now();
    setCurrentRow(rowIdx);
    takeBlockedHosts();
    let sent: RunDetails | undefined; // the resolved request, once prepared
    // "Wait for a Kafka message": each wait ends before the next request; Stop and closing the runner release it.
    let waiting: WaitSession | undefined;
    const stopWaiting = () => waiting?.dispose();
    abortController.signal.addEventListener('abort', stopWaiting);
    try {
      let nextReqName: string | null | undefined = undefined;

      // The same preparation as Send: script chain, variables, params, auth, body, cookies, proxy and settings.
      const scripts = scriptChain(req, collection, folders);
      const orig = scriptRequest(req);
      let mods: ReturnType<typeof diffRequestMods> = {};
      let preRes: Awaited<ReturnType<typeof runPreRequestScript>>;
      const ownUrl = resolveAllVariables(req.url || '', collectionId, iterationData, localVariables, { url: true, onWarn: () => {} });
      const fromScript = hostFromScript(req.url || '', collectionId, localVariables, iterationData);
      const undoScript = beforeScriptWrites(collectionId, localVariables);
      if (scripts.preRequest) {
        preRes = await runPreRequestScript(scripts.preRequest, collectionId, iterationData, localVariables, orig, abortController.signal, info);
        if (preRes && preRes.nextRequest !== undefined) nextReqName = preRes.nextRequest;
        mods = diffRequestMods(orig, preRes?.requestMods);
      }
      const { payload, wire, wsse } = await prepareRequest(req, appRequestContext(collectionId, { collection, folders, mods, scriptHeaders: preRes }, { iterationData, localVariables }));
      const { method: reqMethod, url: sentUrl, headers: sentHeaders = {}, body: requestBody } = payload;
      const reqBody = capBody(bodyWithoutFiles(requestBody));
      // The runner does not ask (prompts are off while it runs): a host that is not allowed fails the row.
      const hostBlocked = scripts.preRequest || fromScript ? await scriptHostChangeBlocked(ownUrl, sentUrl, askScriptHost, fromScript) : null;
      if (hostBlocked) undoScript();
      if (hostBlocked) throw Object.assign(new Error(hostBlocked), { code: 'PRE_SCRIPT' });
      sent = { method: reqMethod, url: sentUrl, requestHeaders: { ...sentHeaders }, requestBody: reqBody.text || undefined, requestTruncated: reqBody.truncated, requestSize: reqBody.size };

      // The transport gets the file variables filled in; history and the scripts keep `payload` ({{name}} as written).
      const wired = await wire();
      if (wsse.sent) sent = { ...sent, requestBody: capBody(wsse.sent.xml).text };
      const wait = activeWait(req);
      const waitScope = { collectionId, iterationData, localVariables };
      if (wait && waitSupport() === 'ok') {
        const planned = await planWait(wait, waitScope);
        if (stopRequestedRef.current) return { halt: true };
        const notSent = (why: string) => Object.assign(new Error(why), { code: 'KAFKA' });
        if ('invalid' in planned) throw notSent(planned.invalid);
        if ('error' in planned) throw notSent(`${CONNECT_FAILED}: ${planned.error}`);
        waiting = startWait(planned.plan);
        const why = await waiting.opened;
        if (stopRequestedRef.current) return { halt: true };
        if (why !== null) throw notSent(`${CONNECT_FAILED}: ${why}`);
        waiting.sent();
      }
      const res = await sendRequest({ ...wired, signal: abortController.signal });
      useCookieStore.getState().storeSetCookies(sentUrl, (res.headers as any)?.['set-cookie'] ?? (res.headers as any)?.['Set-Cookie']);

      const duration = Date.now() - startTime;
      const statusCode = res.status;
      const responseBody = res.body || '';
      if (res.status) waiting?.response(res.isBase64 ? '' : responseBody);
      else waiting?.noResponse();
      recordRunnerHistory(
        { ...(wait ? { settings: { waitForMessage: wait } } : {}), method: reqMethod, url: sentUrl, rawUrl: req.url, name: req.name, requestId: req._id, headers: sentHeaders, body: bodyWithoutFiles(requestBody), rawBody: mods.body === undefined ? typedBody(req.body) : undefined, ...typedCredentials(resolveInheritedAuth(req.auth, folderChainClosestFirst(req.folderId, folders), collection), (req.headers as any[] | undefined)?.filter((h) => !(h?.key in (mods.headers ?? {})))) },
        { responseBody: (res.size || 0) > 512 * 1024 ? `[Response body not saved to history: ${((res.size || 0) / (1024 * 1024)).toFixed(1)} MB, over the 512 KB limit]` : responseBody, responseStatus: statusCode, responseStatusText: res.statusText || '', responseHeaders: res.headers || {}, responseTime: duration, responseSize: res.size || 0 },
      );

      const preTests: RunTest[] = preRes?.testResults || [];
      let testResults: RunTest[] = [];
      if (scripts.test) {
        const scriptReturn = await runTestScript(scripts.test, {
          status: statusCode,
          statusText: res.statusText,
          headers: res.headers || {},
          body: responseBody,
          time: duration,
        }, collectionId, iterationData, localVariables, {
          ...orig, url: sentUrl, method: reqMethod, headers: sentHeaders,
          body: typeof requestBody === 'string' ? requestBody : undefined,
        }, abortController.signal, info);
        // Stopped during the script: the row stays without a status, as for a stop mid-request.
        if (stopRequestedRef.current) return { halt: true };

        if (scriptReturn?.nextRequest !== undefined) {
          nextReqName = scriptReturn.nextRequest;
        }

        testResults = scriptReturn?.testResults || [];
      }
      const waitView = waiting ? await waiting.done : wait ? uncheckedView(wait, waitScope) : undefined;
      if (stopRequestedRef.current) return { halt: true };
      if (waitView) testResults = [...testResults, waitTest(waitView)];
      const testPassed = requestPassed(statusCode, testResults, preTests);
      const resBody = res.isBase64 ? { text: `[binary, ${res.size || 0} bytes]`, truncated: false } : capBody(responseBody);
      const details: RunDetails = { ...sent, responseHeaders: res.headers || {}, responseBody: resBody.text, size: res.size || resBody.size, responseTruncated: resBody.truncated };

      setResults(prev => prev.map((item, idx) => idx !== rowIdx ? item : {
        ...item,
        status: statusCode,
        statusText: res.statusText || 'OK',
        time: duration,
        passed: testPassed,
        note: wsse.note,
        noteQuiet: wsse.quiet,
        tests: [...preTests, ...testResults],
        waitMs: waitView?.ms,
        blockedHosts: takeBlockedHosts(),
        details,
      }));
      if (bail && !testPassed) {
        // The rest show "Not run (stopped)", as after Stop.
        stopRequestedRef.current = true;
        return { halt: true };
      }
      return { halt: false, next: nextReqName };
    } catch (err: any) {
      // Stopped mid-request: leave the row as it was (no status) and end the run.
      if (stopRequestedRef.current) return { halt: true };
      if ((err as any).code === EXTENSION_NOT_INSTALLED_ERROR) {
        // Stop the runner and prompt the user to install the extension
        setShowDownloadModal(true);
        setNoExtension(true);
        return { halt: true };
      }
      const notSentForKafka = err?.code === 'KAFKA';
      if (!notSentForKafka) recordRunnerHistory(
        { method: req.method || 'GET', url: req.url || '', name: req.name, requestId: req._id, headers: {}, body: undefined },
        { responseBody: err.message || '', responseStatus: err.response?.status || 0, responseStatusText: 'Error', responseHeaders: {}, responseTime: Date.now() - startTime, responseSize: 0 },
      );
      setResults(prev => prev.map((item, idx) => idx !== rowIdx ? item : {
        ...item,
        // No answer at all (host down, refused, CORS): status 0, shown as "No response", never a made-up 500.
        status: err.response?.status || 0,
        blockedHosts: takeBlockedHosts(),
        statusText: notSentForKafka ? 'Not sent' : err.response ? 'Error' : err?.code === 'PRE_SCRIPT' ? 'Pre-request script error' : (err?.code === 'EMPTY_URL' || err?.code === 'INVALID_URL') ? 'Invalid request' : 'No response',
        time: Date.now() - startTime,
        passed: false,
        error: connectionError(err, sent?.url || req.url),
        details: sent,
      }));
      if (bail) {
        stopRequestedRef.current = true;
        return { halt: true };
      }
      return { halt: false, next: undefined };
    } finally {
      abortController.signal.removeEventListener('abort', stopWaiting);
      waiting?.dispose();
    }
  };

  const runLoop = async () => {
    const runList = runnable;
    lastRunRef.current = { runList, data: dataArray, dataName: dataFileName, iterations, envId: runEnvId };

    // We will unroll the runs based on iterations
    const allRuns: RunResult[] = [];
    for (let iter = 0; iter < iterations; iter++) {
      for (const r of runList) {
        allRuns.push({
          requestId: r._id,
          name: iterations > 1 ? `${r.name} (iteration ${iter + 1})` : r.name,
          method: r.method || 'GET',
          url: r.url,
          iteration: iter + 1,
        });
      }
    }
    setResults(allRuns);
    setOpenRow(null);
    setStopped(false);
    setRerunRows(null);
    const ctx = await beginRun(); // localVariables persist across the entire runner session

    for (let iter = 0; iter < iterations; iter++) {
      const iterationData = dataArray[iter] || {};

      for (let i = 0; i < runList.length; i++) {
        if (stopRequestedRef.current) break;
        // The row of this request in this iteration (setNextRequest jumps `i`).
        const outcome = await runOne(runList[i], iterationData, iter * runList.length + i, ctx, { iteration: iter, iterationCount: iterations });
        if (outcome.halt) { setStopped(true); setIsRunning(false); return; }
        if (outcome.next === null) break; // Stop iteration
        i = jumpIndex(runList, i, outcome.next); // will be incremented by loop

        // `i` already points before the next request here, also after setNextRequest.
        if (delayMs > 0 && (i + 1 < runList.length || iter + 1 < iterations)) await pause(ctx.abortController.signal);
      }
      if (stopRequestedRef.current) break;
    }

    if (stopRequestedRef.current) setStopped(true);
    setIsRunning(false);
  };

  /** Rerun failed: only the failed rows again, each with its own data row, with the environment, iterations and data file the form shows. Passed rows keep their results. */
  const rerunFailed = async () => {
    const last = lastRunRef.current;
    if (!last) return;
    const rows = failedRows(results);
    if (dataFileError || !iterationsValid) return;
    const again = rows.flatMap((i) => last.runList.find((r) => r._id === results[i].requestId) ?? []);
    if (!(await askRun(runEnvId || null, again, 1)) || closedRef.current) return;
    setRerunRows(rows);
    // What the form shows is what runs: its environment, iterations and data file.
    lastRunRef.current = { ...last, data: dataArray, dataName: dataFileName, iterations, envId: runEnvId };
    applyRunEnv();
    try {
      const ctx = await beginRun();
      for (let n = 0; n < rows.length; n++) {
        if (stopRequestedRef.current) break;
        const rowIdx = rows[n];
        const row = results[rowIdx];
        const req = last.runList.find(r => r._id === row.requestId);
        if (!req) continue;
        // Cleared when its turn comes, so a Stop keeps the old result of the rows not rerun.
        setResults(prev => prev.map((item, idx) => idx !== rowIdx ? item : { requestId: item.requestId, name: item.name, method: item.method, url: item.url, iteration: item.iteration }));
        setOpenRow(o => (o === rowIdx ? null : o));
        const outcome = await runOne(req, dataArray[(row.iteration || 1) - 1] || {}, rowIdx, ctx, { iteration: (row.iteration || 1) - 1, iterationCount: iterations });
        if (outcome.halt) break;
        if (delayMs > 0 && n + 1 < rows.length) await pause(ctx.abortController.signal);
      }
      setIsRunning(false);
    } finally {
      restoreAppEnv();
    }
  };

  const dataFileInputRef = useRef<HTMLInputElement>(null);
  const completedCount = results.filter(r => r.status !== undefined).length;
  const passedCount = results.filter(r => r.passed).length;
  const failedCount = results.filter(r => r.passed === false).length;
  const totalTime = results.reduce((acc, r) => acc + (r.time || 0), 0);

  // A row's address as it will be sent, with the run's environment; secrets stay as {{name}} (UX-K5).
  const shownUrl = (url?: string) => {
    const scopes = scopeLists(collectionId);
    const plain = (list?: any[]) => list?.filter(v => v.type !== 'secret');
    return resolveText(url || '', varMap(scopeValues({ global: plain(scopes.global), environment: plain(environments.find(e => e._id === runEnvId)?.variables), collection: plain(scopes.collection), profile: plain(scopes.profile) })), { onWarn: () => {} });
  };

  return (
    <>
    <ModalOverlay outsideAlways data-testid="collection-runner-modal" role="dialog" aria-modal="true" aria-label={`Run ${folder?.name ?? collectionName}`} onClick={requestClose}>
      <div
        className={`bg-background border border-border rounded-xl shadow-2xl w-full max-w-2xl flex flex-col max-h-[85vh] overflow-hidden ${envLine(runEnvironment)}`}
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-border bg-surface">
          <div className="min-w-0">
            <h2 className="flex min-w-0 text-sm font-semibold text-text" title={folder?.name ?? collectionName}><span className="whitespace-pre">{folder ? 'Run folder “' : 'Run “'}</span><span dir="auto" className="min-w-0 truncate text-left">{folder?.name ?? collectionName}</span>”</h2>
            <p data-testid="runner-scope" dir="auto" className="text-xs text-text-muted mt-0.5">{loadState !== 'ok' ? null : <>{folder ? `In ${collectionName} · ` : ''}{collectionRequests.length} {collectionRequests.length === 1 ? 'request' : 'requests'}{folder ? ', sub-folders included' : ' in collection'}</>}</p>
          </div>
          <button onClick={requestClose} aria-label="Close" className="p-1 pointer-coarse:p-2.5 text-text-muted hover:text-text rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"><X size={16} aria-hidden="true" /></button>
        </div>

        {/* Configuration Bar */}
        <div className="p-3 border-b border-border flex items-center justify-between gap-4 bg-background text-xs flex-wrap">
          <div className="flex flex-col gap-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-text-muted">Environment:</span>
            <select
              className="h-7 bg-background border border-border rounded px-2 text-text focus-visible:outline-none focus-visible:border-focus"
              aria-label="Environment"
              data-testid="runner-env"
              value={runEnvId}
              disabled={isRunning}
              onChange={e => setRunEnvId(e.target.value)}
            >
              <option value="">No environment</option>
              {attachedEnvs.length ? <>
                <optgroup label={`Attached to ${collectionName}`}>
                  {attachedEnvs.map((e, i) => <option key={e._id} value={e._id} dir="auto">{e.name}{i === 0 ? ' (default)' : ''}</option>)}
                </optgroup>
                {environments.length > attachedEnvs.length && <optgroup label="Other environments">
                  {environments.filter(e => !attachedEnvs.includes(e)).map(e => <option key={e._id} value={e._id} dir="auto">{e.name}</option>)}
                </optgroup>}
              </> : environments.map(e => (
                <option key={e._id} value={e._id} dir="auto">{e.name}</option>
              ))}
            </select>
          </div>
          <EnvRunNote env={runEnvironment} note="Asks once before the run starts" testId="runner-env-note" />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-text-muted">Delay:</span>
            <input
              type="number"
              min="0"
              step="100"
              aria-label="Delay between requests in milliseconds"
              value={delayText}
              data-testid="collection-runner-delay"
              disabled={isRunning}
              aria-invalid={!delayValid}
              onChange={e => setDelayText(e.target.value)}
              className={`h-7 bg-background border rounded px-2 text-text w-20 focus-visible:outline-none focus-visible:border-focus text-right ${delayValid ? 'border-border' : 'border-danger'}`}
            />
            <span className="text-text-muted">ms</span>
            {!delayValid && (
              <span data-testid="collection-runner-delay-error" className="text-danger">
                0 or more, whole number
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-text-muted">Iterations:</span>
            <input
              type="number"
              min="1"
              max={MAX_ITERATIONS}
              aria-label="Iterations"
              value={iterationsText}
              data-testid="collection-runner-iterations"
              disabled={isRunning}
              aria-invalid={!iterationsValid}
              onChange={e => { setIterationsText(e.target.value); setIterationsSetNote(''); }}
              className={`h-7 bg-background border rounded px-2 text-text w-20 focus-visible:outline-none focus-visible:border-focus text-right ${iterationsValid ? 'border-border' : 'border-danger'}`}
            />
            {!iterationsValid && (
              <span data-testid="collection-runner-iterations-error" className="text-danger">
                1-{MAX_ITERATIONS} whole number
              </span>
            )}
            {iterationsSetNote && <span data-testid="collection-runner-iterations-note" className="text-text-muted">{iterationsSetNote}</span>}
            {dataFileName && !dataFileError && iterationsValid && noDataRowsNote(iterations, dataArray.length) && (
              <span data-testid="collection-runner-iterations-nodata" className="text-warning">{noDataRowsNote(iterations, dataArray.length)}</span>
            )}
          </div>

          <label className="flex items-center gap-2 text-text-muted" title="When a request fails, the run stops; the rest are not run">
            <input
              type="checkbox"
              className="accent-primary"
              data-testid="collection-runner-bail"
              checked={bail}
              disabled={isRunning}
              onChange={e => setBail(e.target.checked)}
            />
            Stop on first failure
          </label>

          <div className="flex items-center gap-2">
            <span className="text-text-muted">Data file:</span>
            <input
              key={dataInputKey}
              type="file"
              ref={dataFileInputRef}
              tabIndex={-1}
              className="sr-only"
              accept=".json,.csv"
              data-testid="collection-runner-data-file"
              disabled={isRunning}
              aria-label="Data file (JSON or CSV)"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                setDataFileError('');
                const reader = new FileReader();
                reader.onerror = () => { setDataArray([]); setDataFileName(file.name); setDataFileError(dataFileProblem(file.name, new Error('the browser could not open it'))); };
                reader.onload = () => {
                  try {
                    const rows = parseDataFile(file.name, reader.result as string);
                    setDataArray(rows);
                    setDataFileName(file.name);
                    setIterationsSetNote(iterationsNote(Number(iterationsTextRef.current), rows.length, file.name));
                    setIterationsText(String(rows.length));
                  } catch (err: any) {
                    console.error('Error parsing data file', err);
                    // The bad file stays named (with its remove button) and Run waits: it never runs without the data.
                    setDataArray([]);
                    setDataFileName(file.name);
                    setIterationsSetNote('');
                    setDataFileError(dataFileProblem(file.name, err));
                    setDataInputKey(k => k + 1);
                  }
                };
                reader.readAsText(file);
              }}
            />
            <button
              type="button"
              data-testid="collection-runner-data-file-btn"
              onClick={() => dataFileInputRef.current?.click()}
              className="h-7 px-3 rounded border border-border bg-surface text-text hover:bg-hover transition-colors"
            >
              Choose file
            </button>
            {!dataFileName && <span className="text-text-muted">No file chosen</span>}
            {dataFileName && (
              <button
                type="button"
                data-testid="collection-runner-clear-data-file"
                onClick={clearDataFile}
                title="Remove data file"
                className="flex items-center gap-1 text-text-muted hover:text-text"
              >
                {dataFileName} <X size={12} />
              </button>
            )}
            {dataFileError && (
              <span data-testid="collection-runner-data-file-error" className="text-danger">{dataFileError}</span>
            )}
          </div>

          {isRunning ? (
            <button
              data-testid="collection-runner-stop-btn"
              onClick={stopRun}
              className="h-7 flex items-center gap-1.5 px-4 rounded bg-danger-strong hover:bg-danger-strong-hover text-white font-medium transition-colors"
            >
              <Square size={11} className="fill-current" aria-hidden="true" />
              Stop
            </button>
          ) : (
            <button
              data-testid="collection-runner-run-btn"
              onClick={runAll}
              disabled={runnable.length === 0 || !iterationsValid || !delayValid || !!dataFileError}
              className="h-7 flex items-center gap-1.5 px-4 rounded bg-primary-strong hover:bg-primary-strong-hover text-white font-medium disabled:opacity-50 transition-colors"
            >
              <Play size={13} />
              Run
            </button>
          )}
        </div>

        {/* Results Summary */}
        {completedCount > 0 && (
          <div className="grid grid-cols-4 gap-2 p-3 bg-surface border-b border-border text-center text-xs">
            <div className="bg-surface p-2 rounded">
              <div className="text-text-muted">Total</div>
              <div className="text-base font-semibold text-text">{completedCount} / {results.length}</div>
            </div>
            <div data-testid="runner-passed" title="A request passes when all its tests pass. With no tests, it passes when the HTTP status is 2xx or 3xx." className="bg-surface p-2 rounded">
              <div className="text-success">Passed</div>
              <div className="text-base font-semibold text-success">{passedCount}</div>
            </div>
            <div data-testid="runner-failed" title="A request fails when a test fails. With no tests, it fails on an HTTP status of 400 or more (for example 401), or a network error." className="bg-surface p-2 rounded">
              <div className={failedCount > 0 ? 'text-danger' : 'text-text-muted'}>Failed</div>
              <div className={`text-base font-semibold ${failedCount > 0 ? 'text-danger' : 'text-text'}`}>{failedCount}</div>
            </div>
            <div className="bg-surface p-2 rounded">
              <div className="text-text-muted">Total time</div>
              <div className="text-base font-semibold text-text">{totalTime} ms</div>
            </div>
          </div>
        )}

        {!isRunning && results.length > 0 && lastRunRef.current && (
          <p data-testid="collection-runner-last-setup" className="px-3 py-1.5 text-xs text-text-muted border-b border-border">
            {['Last run:', [
              environments.find(e => e._id === lastRunRef.current!.envId)?.name,
              `${lastRunRef.current.iterations} ${lastRunRef.current.iterations === 1 ? 'iteration' : 'iterations'}`,
              lastRunRef.current.dataName,
            ].filter(Boolean).join(', ')].join(' ')}
          </p>
        )}

        {!isRunning && (stopped || rerunRows) && results.length > 0 && (
          <p role="status" data-testid="collection-runner-summary" className="px-3 py-1.5 text-xs text-text border-b border-border">
            {stopped && (noExtension ? 'Stopped: the browser extension is needed to send these requests.' : `Stopped after ${completedCount} of ${results.length} · ${results.length - completedCount} not run`)}
            {stopped && rerunRows && ' · '}
            {rerunRows && (() => {
              const ran = rerunRows.filter(i => results[i]?.status !== undefined);
              const passed = ran.filter(i => results[i].passed).length;
              return `Reran ${ran.length} failed: ${passed} passed, ${ran.length - passed} failed`;
            })()}
          </p>
        )}

        {completedCount > 0 && failedCount > 0 && (
          <p data-testid="collection-runner-fail-hint" className="px-3 py-1.5 text-2xs text-text-muted border-b border-border">
            Requests without tests count as failed on a 4xx/5xx status or a network error.
          </p>
        )}

        {waitSupport() !== 'ok' && (() => {
          const n = results.filter(r => r.tests?.some(t => t.wait && t.skipped)).length;
          return n > 0 && <p role="status" data-testid="runner-kafka-note" className="px-3 py-1.5 text-xs text-text-muted border-b border-border">{n} Kafka {n === 1 ? 'message was' : 'messages were'} not checked. They are checked only in the desktop app.</p>;
        })()}

        <RunnerBlockedNote results={results} isRunning={isRunning} onOpenList={() => { onClose(); openScriptHosts(); }} />

        {isRunning && results.length > 0 && (
          <p role="status" data-testid="collection-runner-progress" className="px-3 py-1.5 text-xs text-text-muted border-b border-border">Running {currentRow + 1} of {results.length}…</p>
        )}

        {/* Choosing which requests run (UX-K3). */}
        {collectionRequests.length > 0 && !isRunning && (results.length === 0 ? (
          <div role="group" aria-label="Choose requests" className="flex items-center gap-2 px-3 py-1.5 border-b border-border text-xs">
            <button type="button" data-testid="collection-runner-select-all" disabled={excludedIds.size === 0} onClick={() => setExcludedIds(new Set())} className={SELECT_BUTTON}>Select all</button>
            <button type="button" data-testid="collection-runner-select-none" disabled={runnable.length === 0} onClick={() => setExcludedIds(new Set(collectionRequests.map(r => r._id)))} className={SELECT_BUTTON}>Select none</button>
            <span role="status" data-testid="collection-runner-selected" className="ml-auto text-text-muted">{runnable.length} of {collectionRequests.length} selected</span>
          </div>
        ) : (
          <p data-testid="collection-runner-locked" className="px-3 py-1.5 text-xs text-text-muted border-b border-border">To change which requests run, clear the results.</p>
        ))}

        {/* Requests List */}
        <div className="flex-1 overflow-y-auto divide-y divide-border">
          {loadState === 'loading' && results.length === 0 ? (
            <div role="status" className="p-8 text-center text-text-muted text-xs">Loading requests…</div>
          ) : loadState === 'error' && results.length === 0 ? (
            <div role="alert" className="p-8 text-center text-xs">
              <p className="text-danger mb-2">Could not load the requests.</p>
              <button type="button" data-testid="collection-runner-retry" onClick={loadRequests} className="px-4 py-1.5 rounded border border-border text-text hover:bg-surface">Retry</button>
            </div>
          ) : collectionRequests.length === 0 ? (
            <div className="p-8 text-center text-text-muted text-xs">No requests in this collection to run.</div>
          ) : (
            (results.length > 0
              ? results.map(r => ({ name: r.name, method: r.method, url: r.url, id: r.requestId }))
              : collectionRequests.map(r => ({ name: r.name, method: r.method || 'GET', url: r.url, id: r._id }))
            ).map((row, idx) => {
              const res = results[idx];
              const canOpen = res?.status !== undefined;
              const isOpen = canOpen && openRow === idx;
              const toggle = () => setOpenRow(isOpen ? null : idx);
              return (
                <React.Fragment key={`${row.id}-${idx}`}>
                <div
                  data-testid="collection-runner-row"
                  className={`p-3 flex flex-wrap items-center justify-between text-xs hover:bg-surface ${canOpen ? 'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus' : ''}`}
                  {...(canOpen ? {
                    role: 'button', tabIndex: 0, 'aria-expanded': isOpen, title: isOpen ? 'Hide details' : 'Show what was sent and received',
                    onClick: toggle,
                    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } },
                  } : {})}
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    {results.length === 0 && (
                      <input
                        type="checkbox" className="accent-primary"
                        data-testid="collection-runner-select"
                        checked={!excludedIds.has(row.id)}
                        onChange={() => toggleExcluded(row.id)}
                        aria-label={`Include ${row.name}`}
                      />
                    )}
                    <span className={`font-mono font-bold w-12 shrink-0 ${
                      row.method === 'GET' ? 'text-get' :
                      row.method === 'POST' ? 'text-post' :
                      row.method === 'PUT' ? 'text-put' :
                      row.method === 'DELETE' ? 'text-delete' : 'text-text-muted'
                    }`}>
                      {row.method || 'GET'}
                    </span>
                    <span dir="auto" className="text-text truncate text-left font-medium">{row.name}</span>
                    <span className="text-text-muted truncate text-2xs hidden sm:inline">{shownUrl(row.url)}</span>
                  </div>

                  <div className="flex items-center gap-3 shrink-0 ml-2">
                    {res?.status !== undefined ? (
                      <>
                        {res.status === 0 ? (
                          <span data-testid="runner-no-response" title={res.error || 'The request got no answer'} className="font-semibold text-delete">{res.statusText === 'Invalid request' || res.statusText === 'Not sent' ? res.statusText : 'No response'}</span>
                        ) : (
                          <span className={`font-mono font-semibold ${res.passed ? 'text-get' : 'text-delete'}`}>
                            {res.status}
                          </span>
                        )}
                        <span className="text-text-muted w-14 text-right">{res.time} ms</span>
                        {res.passed ? (
                          <CheckCircle size={15} className="text-success" aria-label="Passed" />
                        ) : (
                          <XCircle size={15} className="text-danger" aria-label="Failed" />
                        )}
                      </>
                    ) : isRunning && currentRow === idx ? (
                      <Loader2 size={14} className="animate-spin text-primary-strong dark:text-primary" />
                    ) : results.length > 0 ? (
                      <span className="text-text-muted">{stopped ? 'Not run (stopped)' : 'Pending'}</span>
                    ) : null}
                  </div>
                  {res?.note && (
                    <div data-testid="runner-wsse-note" className={`basis-full mt-1 pl-6 [overflow-wrap:anywhere] ${res.noteQuiet ? 'text-text-muted' : 'text-warning'}`}>{res.note}</div>
                  )}
                  {res?.blockedHosts && res.blockedHosts.length > 0 && (
                    <div data-testid="runner-blocked-host" className="basis-full mt-1 pl-6 text-warning" title="Workspace settings > Script hosts">
                      A script call was blocked: {res.blockedHosts.join(', ')} is not an allowed script host. A workspace owner can add it in Workspace settings &gt; Script hosts.
                    </div>
                  )}
                  {res?.tests?.filter(t => t.wait).map(t => (
                    <div key={t.name} data-testid="runner-kafka-wait" className={`basis-full mt-1 pl-6 [overflow-wrap:anywhere] ${t.skipped || t.passed ? 'text-text-muted' : 'text-delete'}`}>{waitLine(t, res.waitMs)}</div>
                  ))}
                  {/* EXPLORE-R2-RUN-WHY: a failed row says why (the first failed test, or the error), without opening the request. */}
                  {res?.status !== undefined && !res.passed && (() => {
                    const t = res.tests?.find(x => !x.passed && !x.wait); // the wait has its own line above
                    const why = t ? `${t.name}${t.error ? `: ${t.error}` : ''}` : res.error || (res.status >= 400 ? `Status ${res.status}` : '');
                    // R6-BLOCKED-ROW-CUT: the whole reason wraps; a blocked script call also names where to allow the host.
                    const blocked = !!res.blockedHosts?.length;
                    return why ? <div data-testid="runner-fail-reason" className="basis-full mt-1 pl-6 text-delete [overflow-wrap:anywhere]" title={blocked ? `${why}\nAdd the host in Workspace settings > Script hosts` : why}>{why}</div> : null;
                  })()}
                </div>
                {isOpen && <RunRowDetails result={res} />}
                </React.Fragment>
              );
            })
          )}
        </div>

        {showCli && folder && <p data-testid="runner-cli-folder-note" className="px-3 pt-2 text-xs text-text-muted border-t border-border">The command runs the whole collection, not only this folder.</p>}
        {showCli && <RunnerCliPanel id="collection-runner-cli" collectionId={collectionId} collectionName={collectionName} requests={collectionRequests} envId={runEnvId} dataFile={dataFileName && !dataFileError ? dataFileName : undefined} iterations={iterationsValid ? iterations : 1} bail={bail} />}

        {/* Footer */}
        <div className="relative sm:static p-3 border-t border-border flex flex-wrap justify-end gap-2">
          <button
            type="button"
            data-testid="collection-runner-cli-btn"
            aria-expanded={showCli}
            aria-controls={showCli ? 'collection-runner-cli' : undefined}
            onClick={() => setShowCli(v => !v)}
            className="mr-auto py-1.5 text-xs underline text-primary-strong dark:text-primary flex items-center gap-1"
          >
            {showCli ? <ChevronDown size={13} aria-hidden="true" data-testid="collection-runner-cli-chevron-open" /> : <ChevronRight size={13} aria-hidden="true" data-testid="collection-runner-cli-chevron-closed" />}
            Run in CI from the command line
          </button>
          {failedCount > 0 && !isRunning && lastRunRef.current && (
            <button
              data-testid="collection-runner-rerun-failed-btn"
              disabled={!!dataFileError || !iterationsValid}
              onClick={() => void rerunFailed()}
              className="flex items-center gap-1.5 px-4 py-1.5 text-xs rounded border border-border text-text hover:bg-surface"
            >
              <RotateCcw size={13} aria-hidden="true" />
              Rerun failed ({failedCount})
            </button>
          )}
          {results.length > 0 && !isRunning && (
            <button
              data-testid="collection-runner-reset-btn"
              onClick={() => { setResults([]); setOpenRow(null); setStopped(false); setRerunRows(null); }}
              className="px-4 py-1.5 text-xs rounded border border-border text-text-muted hover:bg-surface"
            >
              Clear results
            </button>
          )}
          {completedCount > 0 && <RunExportMenu onPick={exportResults} />}
          <button
            data-testid="collection-runner-close-btn"
            onClick={requestClose}
            className="px-4 py-1.5 text-xs rounded border border-border text-text-muted hover:bg-surface"
          >
            Close
          </button>
        </div>
      </div>
    </ModalOverlay>
      {/* Outside the backdrop: React events bubble through portals, and a backdrop click closes the runner. */}
      {askStop && isRunning && (
        <ConfirmModal
          title="Stop the run and close?"
          message="The run is still sending requests. The requests not sent yet will not run."
          confirmLabel="Stop and close"
          cancelLabel="Keep running"
          onConfirm={() => {
            stopRun();
            // Kept for when the runner is opened again, as a finished run is.
            savedRuns.set(runKey, { results, stopped: true, rerunRows, last: lastRunRef.current });
            onClose();
          }}
          onCancel={() => setAskStop(false)}
        />
      )}
      {missing && (
        <MissingVariablesModal
          missing={missing}
          used={usedNames.current}
          collectionId={collectionId}
          requestName={runCollection?.name}
          action="run"
          onCreated={() => { setMissing(null); startRun(); }}
          onRunAnyway={() => { setMissing(null); startRun(); }}
          onCancel={() => { setMissing(null); restoreAppEnv(); }}
        />
      )}
    </>
  );
};

export default CollectionRunnerModal;
