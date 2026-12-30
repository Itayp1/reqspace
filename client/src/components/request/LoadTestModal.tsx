import { useEscape } from '../../hooks/useEscape';
import { fileProblem } from '../../utils/fileBody';
import { scriptHostRefused } from '../../utils/scripts';
import { prepareRequest } from '../../utils/prepareRequest';
import { appRequestContext } from '../../utils/appRequestContext';
import React, { useState } from 'react';
import { X, Play, StopCircle, Activity } from 'lucide-react';
import { useRequestStore, type ActiveRequest } from '../../store/requestStore';
import { ModalOverlay } from '../common/ModalOverlay';
import { ConfirmModal } from '../common/ConfirmModal';
import { sendRequest } from '../../transport';
import { useEnvironmentStore } from '../../store/environmentStore';
import { askLoadTest } from '../../store/askStore';
import { envLine } from '../../utils/envSettings';
import { EnvRunNote } from '../environment/EnvMark';
import { useCollectionStore, type Folder } from '../../store/collectionStore';

export const MAX_ITERATIONS = 10000;
export const MAX_CONCURRENCY = 100;

/** Returns an error message for unusable iterations/concurrency values, or null. */
export function validateLoadTestConfig(iterations: unknown, concurrency: unknown): string | null {
  const it = Number(iterations);
  const cc = Number(concurrency);
  if (iterations === '' || iterations === null || !Number.isInteger(it) || it < 1 || it > MAX_ITERATIONS) {
    return `Iterations must be a whole number between 1 and ${MAX_ITERATIONS}`;
  }
  if (concurrency === '' || concurrency === null || !Number.isInteger(cc) || cc < 1 || cc > MAX_CONCURRENCY) {
    return `Concurrency must be a whole number between 1 and ${MAX_CONCURRENCY}`;
  }
  return null;
}

/** p-th percentile (nearest-rank) of an unsorted list. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

interface Props {
  onClose: () => void;
}

function buildIterationRequest(req: ActiveRequest) {
  const { collections, foldersByCollection } = useCollectionStore.getState();
  const folders = Object.values(foldersByCollection).filter((v): v is Folder[] => Array.isArray(v)).flat();
  const collection = collections.find(c => c._id === req.collectionId);
  return prepareRequest(req, appRequestContext(req.collectionId, { collection, folders }));
}

export function LoadTestModal({ onClose }: Props) {
  const [askStop, setAskStop] = useState(false);
  // Closing hides the progress but not the traffic, so a running test asks first.
  const requestClose = () => { if (isRunning) setAskStop(true); else onClose(); };
  useEscape(requestClose);
  const { activeRequest } = useRequestStore();
  const environment = useEnvironmentStore((s) => s.environments.find((e) => e._id === s.activeEnvironmentId));
  
  const [iterations, setIterations] = useState(10);
  const [concurrency, setConcurrency] = useState(1);
  const [isRunning, setIsRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  
  const [results, setResults] = useState<{
    total: number;
    success: number;
    failed: number;
    minTime: number;
    maxTime: number;
    avgTime: number;
    p95Time: number;
    rps: number;
    times: number[];
  }>({ total: 0, success: 0, failed: 0, minTime: 0, maxTime: 0, avgTime: 0, p95Time: 0, rps: 0, times: [] });
  const [configError, setConfigError] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);

  const abortControllerRef = React.useRef<AbortController | null>(null);
  // Start waits (maybe on the host question) before it shows as running: one start at a time, none once closed.
  const startingRef = React.useRef(false);
  const closedRef = React.useRef(false);
  React.useEffect(() => {
    closedRef.current = false;
    return () => { closedRef.current = true; abortControllerRef.current?.abort(); };
  }, []);

  if (!activeRequest) return null;

  const handleStart = async () => {
    if (isRunning || startingRef.current) return;
    const error = validateLoadTestConfig(iterations, concurrency);
    setConfigError(error);
    if (error) return;
    const fileWhy = fileProblem(activeRequest?.body);
    if (fileWhy !== null) { setConfigError(fileWhy); return; }
    // Asked once, before the run starts.
    const resolved = async () => (await (await buildIterationRequest(activeRequest)).wire()).url;
    startingRef.current = true;
    const refused = await scriptHostRefused(activeRequest.url || '', resolved, activeRequest.collectionId).catch((e: any) => String(e?.message || e));
    // Closed meanwhile, or another tab is now in front.
    const moved = () => closedRef.current || useRequestStore.getState().activeRequest?.tabId !== activeRequest.tabId;
    if (moved() || refused) {
      startingRef.current = false;
      if (!moved()) setConfigError(refused);
      return;
    }
    // Then the environment's question, before the first request.
    const ok = await askLoadTest(activeRequest, iterations, concurrency);
    startingRef.current = false;
    if (!ok || moved()) return;
    setIsRunning(true);
    setStopped(false);
    setAskStop(false);
    setProgress(0);
    setResults({ total: 0, success: 0, failed: 0, minTime: 0, maxTime: 0, avgTime: 0, p95Time: 0, rps: 0, times: [] });
    const runStart = Date.now();
    
    abortControllerRef.current = new AbortController();
    
    let completed = 0;
    const times: number[] = [];
    let success = 0;
    let failed = 0;

    const worker = async () => {
      while (completed < iterations && !abortControllerRef.current?.signal.aborted) {
        // Need to claim a task
        completed++;
        setProgress(completed);
        
        const start = Date.now();
        try {
          // Built per iteration so {{$guid}}/{{$timestamp}} get a fresh value each time. No scripts run here.
          const { wire } = await buildIterationRequest(activeRequest);
          const request = await wire();
          if (abortControllerRef.current?.signal.aborted) break;
          const res = await sendRequest({ ...request, signal: abortControllerRef.current?.signal });
          // An HTTP error status is a failed request, not a success.
          if (res.status >= 400 || res.status === 0) failed++;
          else success++;
        } catch (e: any) {
          if (e.name !== 'CanceledError') failed++;
        }
        const time = Date.now() - start;
        times.push(time);
        
        setResults({
          total: times.length,
          success,
          failed,
          minTime: Math.min(...times),
          maxTime: Math.max(...times),
          avgTime: Math.round(times.reduce((a, b) => a + b, 0) / times.length),
          p95Time: percentile(times, 95),
          rps: Math.round((times.length / Math.max(0.001, (Date.now() - runStart) / 1000)) * 100) / 100,
          times
        });
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, iterations) }, () => worker());
    await Promise.allSettled(workers);
    setIsRunning(false);
  };

  const handleStop = () => {
    abortControllerRef.current?.abort();
    setIsRunning(false);
    setStopped(true);
  };

  return (
    <ModalOverlay data-testid="load-test-modal" role="dialog" aria-modal="true" aria-labelledby="load-test-title">
      <div className={`bg-background text-text rounded-lg shadow-xl w-[600px] max-w-[95vw] border border-border flex flex-col ${envLine(environment)}`}>
        <div className="flex items-center justify-between p-4 border-b border-border">
          <h2 id="load-test-title" className="flex items-center gap-2 text-text text-lg font-semibold">
            <Activity className="w-5 h-5 text-primary-strong dark:text-primary" aria-hidden="true" />
            Load test
          </h2>
          <button onClick={requestClose} aria-label="Close" className="p-1 text-text-muted hover:text-text rounded">
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>
        
        <div className="p-4 space-y-4">
          <p data-testid="load-test-note" className="text-sm text-text-muted">Sends real requests to the server. Scripts do not run here.</p>
          {activeRequest?.settings?.waitForMessage?.on && <p data-testid="load-test-kafka-note" className="text-sm text-text-muted">Kafka waits are ignored in a load test.</p>}
          <EnvRunNote env={environment} note="Asks once before the test starts" testId="load-test-env" />
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-1">Iterations</label>
              <input
                type="number"
                data-testid="load-test-iterations"
                aria-label="Iterations"
                min="1"
                max={MAX_ITERATIONS}
                value={Number.isNaN(iterations) ? '' : iterations}
                onChange={e => setIterations(e.target.value === '' ? NaN : Number(e.target.value))}
                disabled={isRunning}
                className="w-full h-9 px-2 text-sm border border-border rounded bg-transparent outline-none focus:border-focus"
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Concurrency</label>
              <input
                type="number"
                data-testid="load-test-concurrency"
                aria-label="Concurrency"
                min="1"
                max={MAX_CONCURRENCY}
                value={Number.isNaN(concurrency) ? '' : concurrency}
                onChange={e => setConcurrency(e.target.value === '' ? NaN : Number(e.target.value))}
                disabled={isRunning}
                className="w-full h-9 px-2 text-sm border border-border rounded bg-transparent outline-none focus:border-focus"
              />
            </div>
          </div>

          {configError && (
            <div data-testid="load-test-error" role="alert" className="text-sm text-danger">{configError}</div>
          )}

          <div className="p-4 border border-border rounded bg-surface">
            <div className="grid grid-cols-3 gap-4 text-center">
              <div>
                <div data-testid="load-test-success" className="text-2xl font-bold text-success">{results.success}</div>
                <div className="text-xs text-text-muted uppercase">Success</div>
              </div>
              <div>
                <div data-testid="load-test-failed" className="text-2xl font-bold text-danger">{results.failed}</div>
                <div className="text-xs text-text-muted uppercase">Failed</div>
              </div>
              <div>
                <div className="text-2xl font-bold text-text">{results.avgTime} ms</div>
                <div className="text-xs text-text-muted uppercase">Avg response</div>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-text-muted">
              <span>Min: {results.minTime || 0} ms</span>
              <span>Max: {results.maxTime || 0} ms</span>
              <span data-testid="load-test-p95">p95: {results.p95Time || 0} ms</span>
              <span data-testid="load-test-rps">RPS: {results.rps || 0}</span>
              <span data-testid="load-test-total">Total: {results.total}</span>
              {/* Said once, when the run is over: the numbers above change too often to announce. */}
              <span role="status" data-testid="load-test-announce" className="sr-only">{!isRunning && results.total > 0 ? `Load test finished: ${results.success} succeeded, ${results.failed} failed.` : ''}</span>
            </div>
          </div>
          
          {isRunning && (
            <div role="progressbar" aria-label="Load test progress" aria-valuemin={0} aria-valuemax={iterations} aria-valuenow={results.total} className="w-full bg-border rounded-full h-2.5">
              <div className="bg-primary-strong h-2.5 rounded-full transition-all duration-200" style={{ width: `${Math.min(100, (progress / iterations) * 100)}%` }}></div>
            </div>
          )}
          {stopped && !isRunning && (
            <p role="status" data-testid="load-test-stopped" className="text-sm text-text-muted">Stopped after {results.total} of {iterations} requests.</p>
          )}
        </div>

        <div className="p-4 border-t border-border flex justify-end gap-2 bg-surface">
          <button data-testid="load-test-close-btn" onClick={requestClose} className="px-4 py-2 border border-border rounded text-sm hover:bg-border">
            Close
          </button>
          {!isRunning ? (
            <button data-testid="load-test-start-btn" onClick={handleStart} className="px-4 py-2 bg-primary-strong hover:bg-primary-strong-hover text-white rounded text-sm font-medium flex items-center gap-1">
              <Play size={16} /> Start
            </button>
          ) : (
            <button data-testid="load-test-stop-btn" onClick={handleStop} className="px-4 py-2 bg-danger-strong hover:bg-danger-strong-hover text-white rounded text-sm font-medium flex items-center gap-1">
              <StopCircle size={16} /> Stop
            </button>
          )}
        </div>
      </div>
      {askStop && isRunning && (
        <ConfirmModal
          title="Stop the load test?"
          message="The test is still sending requests. Closing stops it."
          confirmLabel="Stop and close"
          cancelLabel="Keep running"
          onConfirm={() => { handleStop(); onClose(); }}
          onCancel={() => setAskStop(false)}
        />
      )}
    </ModalOverlay>
  );
}
