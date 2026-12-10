import SandboxWorker from '../sandbox/worker?worker';
import { useEnvironmentStore } from '../store/environmentStore';
import { useCollectionStore } from '../store/collectionStore';
import { useConsoleStore } from '../store/consoleStore';
import { sendRequest } from '../transport';

/** What pm.request is built from. bodyDef/auth are the stored definitions (urlencoded, form-data, bearer...). */
export type SandboxRequest = { url: string; method: string; headers: Record<string, string>; body?: any; id?: string; name?: string; bodyDef?: any; auth?: any };

interface ScriptResult {
  nextRequest?: string;
  testResults: Array<{ name: string; passed: boolean; error?: string }>;
  visualizerData?: { template: string; data?: any };
  headerWrites?: Record<string, string>;
  removedHeaders?: string[];
  /** Final state of pm.request after the script ran (pre-request only). */
  requestMods?: { url?: string; method?: string; headers?: Record<string, string>; body?: any };
}

function serializeVariables(collectionId?: string, iterationData?: Record<string, any>, localVariables?: Map<string, string>) {
  const { environments, activeEnvironmentId, globalEnvironment } = useEnvironmentStore.getState();
  const activeEnv = environments.find((e: any) => e._id === activeEnvironmentId);
  const { collections } = useCollectionStore.getState();
  const col = collections.find((c: any) => c._id === collectionId);
  
  const envVars = activeEnv?.variables.reduce((acc: any, v: any) => ({...acc, [v.key]: v.currentValue}), {}) || {};
  const globVars = globalEnvironment?.variables.reduce((acc: any, v: any) => ({...acc, [v.key]: v.currentValue}), {}) || {};
  const collVars: Record<string, any> = {};
  const localVars: Record<string, any> = {};

  if (col) col.variables?.forEach((v: any) => collVars[v.key] = v.value);
  if (localVariables) localVariables.forEach((val: any, key: any) => localVars[key] = val);

  return { environment: envVars, globals: globVars, collection: collVars, data: { ...(iterationData || {}) }, local: localVars };
}

/** The Postman request definition given to pm.sendRequest (a URL or {url, method, header, body}) as a transport request. */
function scriptRequest(request: any) {
  if (typeof request === 'string') return { method: 'GET', url: request, headers: {} };
  const headers: Record<string, string> = {};
  const given = request.header ?? request.headers ?? {};
  const rows = typeof given === 'string'
    ? given.split('\n').filter((l) => l.includes(':')).map((l) => ({ key: l.slice(0, l.indexOf(':')).trim(), value: l.slice(l.indexOf(':') + 1).trim() }))
    : Array.isArray(given) ? given : Object.entries(given).map(([key, value]) => ({ key, value }));
  for (const h of rows as any[]) if (h?.key && !h.disabled) headers[h.key] = String(h.value ?? '');
  const contentType = (value: string) => {
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = value;
  };
  const on = (list: any[] | undefined) => (list || []).filter((i) => i?.key && !i.disabled);

  const def = request.body;
  let body: any = typeof def === 'string' ? def : undefined;
  if (def?.mode === 'raw') {
    body = typeof def.raw === 'string' ? def.raw : JSON.stringify(def.raw);
    if (def.options?.raw?.language === 'json') contentType('application/json');
  } else if (def?.mode === 'urlencoded') {
    body = new URLSearchParams(on(def.urlencoded).map((i) => [i.key, String(i.value ?? '')])).toString();
    contentType('application/x-www-form-urlencoded');
  } else if (def?.mode === 'formdata') {
    // A script has no files to attach: text rows only.
    body = { _isFormData: true, items: on(def.formdata).filter((i) => i.type !== 'file').map((i) => ({ type: 'text', key: i.key, value: String(i.value ?? '') })) };
  } else if (def?.mode === 'graphql') {
    let variables = def.graphql?.variables;
    if (typeof variables === 'string') try { variables = JSON.parse(variables); } catch { /* sent as text */ }
    body = JSON.stringify({ query: def.graphql?.query, variables });
    contentType('application/json');
  }
  return { method: request.method || 'GET', url: request.url, headers, body };
}

async function executeInSandbox(phase: 'pre-request' | 'test', script: string, options: {
  collectionId?: string;
  iterationData?: Record<string, any>;
  localVariables?: Map<string, string>;
  response?: any;
  request?: SandboxRequest;
}): Promise<ScriptResult> {
  if (!script || !script.trim()) return { testResults: [] };
  
  return new Promise<ScriptResult>((resolve) => {
    let requestCount = 0;
    const worker = new SandboxWorker();
    
    worker.onmessage = (e) => {
      const msg = e.data;
      if (msg.type === 'result') {
        worker.terminate();
        
        const headerWrites: Record<string, string> = {};
        const removedHeaders: string[] = [];

        msg.variableWrites?.forEach((w: any) => {
           if (w.scope === 'environment' && w.action === 'set') {
             const { environments, activeEnvironmentId, setEnvironments } = useEnvironmentStore.getState();
             const activeEnv = environments.find((e: any) => e._id === activeEnvironmentId);
             if (activeEnv) {
               const existing = activeEnv.variables.find((v: any) => v.key === w.key);
               let newVars;
               if (existing) {
                 newVars = activeEnv.variables.map((v: any) => v.key === w.key ? { ...v, currentValue: w.value } : v);
               } else {
                 newVars = [...activeEnv.variables, { key: w.key, initialValue: String(w.value), currentValue: String(w.value), isSecret: false, enabled: true }];
               }
               setEnvironments(environments.map((e: any) => e._id === activeEnv._id ? { ...e, variables: newVars } : e));
             }
           } else if (w.scope === 'environment' && (w.action === 'unset' || w.action === 'clear')) {
             const { environments, activeEnvironmentId, setEnvironments } = useEnvironmentStore.getState();
             const activeEnv = environments.find((e: any) => e._id === activeEnvironmentId);
             if (activeEnv) {
               const newVars = activeEnv.variables.filter((v: any) => w.action === 'clear' ? false : v.key !== w.key);
               setEnvironments(environments.map((e: any) => e._id === activeEnv._id ? { ...e, variables: newVars } : e));
             }
           } else if (w.scope === 'globals' && (w.action === 'unset' || w.action === 'clear')) {
             const { globalEnvironment, setGlobalEnvironment } = useEnvironmentStore.getState();
             if (globalEnvironment) {
               const newVars = globalEnvironment.variables.filter((v: any) => w.action === 'clear' ? false : v.key !== w.key);
               setGlobalEnvironment({ ...globalEnvironment, variables: newVars });
             }
           } else if (w.scope === 'globals' && w.action === 'set') {
             const { globalEnvironment, setGlobalEnvironment } = useEnvironmentStore.getState();
             if (globalEnvironment) {
               const existing = globalEnvironment.variables.find((v: any) => v.key === w.key);
               let newVars;
               if (existing) {
                 newVars = globalEnvironment.variables.map((v: any) => v.key === w.key ? { ...v, currentValue: w.value } : v);
               } else {
                 newVars = [...globalEnvironment.variables, { key: w.key, initialValue: String(w.value), currentValue: String(w.value), isSecret: false, enabled: true }];
               }
               setGlobalEnvironment({ ...globalEnvironment, variables: newVars });
             }
           } else if (w.scope === 'reqSpace' && w.action === 'setNextRequest') {
             // This is captured and returned at the end, nothing to mutate in store.
           } else if (w.scope === 'header') {
             if (w.action === 'set') {
               headerWrites[String(w.key).toLowerCase()] = String(w.value);
             } else if (w.action === 'remove') {
               removedHeaders.push(w.key);
             }
           } else if (w.scope === 'data' && w.action === 'unset') {
             if (options.iterationData) delete options.iterationData[w.key];
           } else if ((w.scope === 'local' || w.scope === 'collection') && w.action === 'set') {
             options.localVariables?.set(w.key, String(w.value));
           } else if ((w.scope === 'local' || w.scope === 'collection') && w.action === 'unset') {
             options.localVariables?.delete(w.key);
           } else if ((w.scope === 'local' || w.scope === 'collection') && w.action === 'clear') {
             options.localVariables?.clear();
           }
        });
        
        msg.consoleLines?.forEach((c: any) => {
           useConsoleStore.getState().addLog({ type: c.level as any, message: c.args.map((a: any) => String(a)).join(' ') });
        });
        
        resolve({
           nextRequest: msg.variableWrites?.find((w: any) => w.scope === 'reqSpace' && w.key === 'nextRequest')?.value,
           testResults: msg.testResults || [],
           visualizerData: msg.visualizer,
           headerWrites,
           removedHeaders,
           requestMods: msg.requestMods
        });
      } else if (msg.type === 'error') {
        worker.terminate();
        useConsoleStore.getState().addLog({ type: 'error', message: msg.error });
        resolve({ testResults: [{ name: 'Script Execution', passed: false, error: msg.error }] });
      } else if (msg.type === 'sendRequest') {
        const { id, request } = msg;
        requestCount++;
        if (requestCount > 10) {
          worker.postMessage({ type: 'sendRequestResult', id, error: 'Request limit exceeded (10 max)' });
          return;
        }
        sendRequest(scriptRequest(request))
          .then((res: any) => {
            worker.postMessage({ type: 'sendRequestResult', id, response: { ...res, code: res.status } });
          })
          .catch((err: any) => {
             worker.postMessage({ type: 'sendRequestResult', id, error: err.message });
          });
      }
    };
    
    worker.onerror = (err) => {
      worker.terminate();
      resolve({ testResults: [{ name: 'Script Execution', passed: false, error: err.message }] });
    };
    
    const variables = serializeVariables(options.collectionId, options.iterationData, options.localVariables);
    
    let serializedResponse = undefined;
    if (options.response) {
      serializedResponse = {
        code: options.response.status,
        status: options.response.statusText,
        responseTime: options.response.time,
        headers: options.response.headers,
        body: options.response.body,
      };
    }
    
    worker.postMessage({ type: 'run', phase, script, request: options.request, response: serializedResponse, variables });
  });
}

export async function runPreRequestScript(script?: string, collectionId?: string, iterationData?: Record<string, any>, localVariables = new Map<string, string>(), request?: SandboxRequest) {
  if (!script || !script.trim()) return undefined;
  return executeInSandbox('pre-request', script, { collectionId, iterationData, localVariables, request });
}

export async function runTestScript(script?: string, response?: any, collectionId?: string, iterationData?: Record<string, any>, localVariables = new Map<string, string>(), request?: SandboxRequest) {
  if (!script || !script.trim()) return undefined;
  return executeInSandbox('test', script, { collectionId, iterationData, localVariables, response, request });
}

type ReqShape = SandboxRequest;

/** Returns only the parts of pm.request a pre-request script actually changed. */
export function diffRequestMods(original: ReqShape, mods?: Partial<ReqShape>): { url?: string; method?: string; headers?: Record<string, string>; removedHeaders?: string[]; body?: any } {
  const out: { url?: string; method?: string; headers?: Record<string, string>; removedHeaders?: string[]; body?: any } = {};
  if (!mods) return out;
  if (typeof mods.url === 'string' && mods.url !== original.url) out.url = mods.url;
  if (typeof mods.method === 'string' && mods.method !== original.method) out.method = mods.method;
  if (mods.headers) {
    const changed: Record<string, string> = {};
    for (const [k, v] of Object.entries(mods.headers)) {
      if (original.headers[k] !== v) changed[k] = String(v);
    }
    if (Object.keys(changed).length) out.headers = changed;
    const kept = new Set(Object.keys(mods.headers).map((k) => k.toLowerCase()));
    const removed = Object.keys(original.headers).filter((k) => !kept.has(k.toLowerCase()));
    if (removed.length) out.removedHeaders = removed;
  }
  if (mods.body !== undefined && mods.body !== original.body) out.body = mods.body;
  return out;
}
