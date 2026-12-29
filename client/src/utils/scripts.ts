import SandboxWorker from '../sandbox/worker?worker';
import { useEnvironmentStore } from '../store/environmentStore';
import { scopeLists, sessionCollectionKeys, snapshotSessionCollection, writeSessionCollection } from './variables';
import { useConsoleStore } from '../store/consoleStore';
import { useCollectionStore } from '../store/collectionStore';
import { sendRequest } from '../transport';
import { askScriptHost, useScriptHostStore } from '../store/scriptHostStore';
import { connectionHostBlocked, executeScript, scriptSetHost, snapshotLocals, type ScriptHost, type ScriptOptions, type ScriptWorker, type SandboxRequest } from './scriptHost';
import { undoPersonal, undoScriptWrites } from './scriptVarWrites';
import { savePersonalFromScript } from './saveVariable';

export { diffRequestMods, type SandboxRequest } from './scriptHost';

/** The app's side of the sandbox: a Web Worker, the transport, the Console and the variable stores. */
function appHost(collectionId?: string): ScriptHost {
  return {
    createWorker: () => new SandboxWorker() as unknown as ScriptWorker,
    send: (request) => sendRequest(request),
    checkHost: (url, who) => askScriptHost(url, who && { ...who, collectionName: useCollectionStore.getState().collections.find((c) => c._id === collectionId)?.name }),
    allowedHosts: () => useScriptHostStore.getState().hosts.map((h) => h.host),
    log: (level, message) => useConsoleStore.getState().addLog({ type: level as any, message }),
    scopes: () => scopeLists(collectionId),
    writeCollection: (action, key, value) => writeSessionCollection(collectionId, action, key, value),
    writePersonal: savePersonalFromScript,
    readScope: (scope) => {
      const { environments, activeEnvironmentId, globalEnvironment } = useEnvironmentStore.getState();
      return scope === 'global' ? globalEnvironment?.variables : environments.find((e) => e._id === activeEnvironmentId)?.variables;
    },
    writeScope: (scope, variables) => {
      const { environments, activeEnvironmentId, setEnvironments, globalEnvironment, setGlobalEnvironment } = useEnvironmentStore.getState();
      if (scope === 'environment') setEnvironments(environments.map((e) => (e._id === activeEnvironmentId ? { ...e, variables } : e)));
      else if (globalEnvironment) setGlobalEnvironment({ ...globalEnvironment, variables });
    },
  };
}

/** Is a script-written variable part of this URL's host? Ask before the request's pre-request script runs. */
export const hostFromScript = (url: string, collectionId: string | undefined, localVariables: Map<string, string>, iterationData?: Record<string, any>) =>
  scriptSetHost(url, scopeLists(collectionId), localVariables, iterationData, sessionCollectionKeys(collectionId));

/** For a load test or a live connection: null, or why nothing is sent. Asks only when a script value is in the host. */
export async function scriptHostRefused(url: string, resolved: () => string | Promise<string>, collectionId: string | undefined): Promise<string | null> {
  return hostFromScript(url, collectionId, new Map()) ? connectionHostBlocked(await resolved(), askScriptHost) : null;
}

/** Taken before a pre-request script; calling the result drops what it wrote to variables (the send was stopped). */
export function beforeScriptWrites(collectionId: string | undefined, localVariables: Map<string, string>): () => void {
  const undo = [snapshotLocals(localVariables), snapshotSessionCollection(collectionId)];
  const { environments, activeEnvironmentId, globalEnvironment, userProfileVariables } = useEnvironmentStore.getState();
  const env = environments.find((e) => e._id === activeEnvironmentId)?.variables;
  const global = globalEnvironment?.variables;
  return () => {
    undo.forEach((u) => u());
    const now = useEnvironmentStore.getState();
    savePersonalFromScript(undoPersonal(userProfileVariables, now.userProfileVariables));
    if (env) now.setEnvironments(now.environments.map((e) => (e._id === activeEnvironmentId ? { ...e, variables: undoScriptWrites(env, e.variables) } : e)));
    if (global && now.globalEnvironment) now.setGlobalEnvironment({ ...now.globalEnvironment, variables: undoScriptWrites(global, now.globalEnvironment.variables) });
  };
}

const execute = (phase: 'pre-request' | 'test', script: string, collectionId: string | undefined, options: ScriptOptions) =>
  executeScript(appHost(collectionId), phase, script, options);

export async function runPreRequestScript(script?: string, collectionId?: string, iterationData?: Record<string, any>, localVariables = new Map<string, string>(), request?: SandboxRequest, signal?: AbortSignal, info?: ScriptOptions['info']) {
  if (!script || !script.trim()) return undefined;
  return execute('pre-request', script, collectionId, { iterationData, localVariables, request, signal, info });
}

export async function runTestScript(script?: string, response?: any, collectionId?: string, iterationData?: Record<string, any>, localVariables = new Map<string, string>(), request?: SandboxRequest, signal?: AbortSignal, info?: ScriptOptions['info']) {
  if (!script || !script.trim()) return undefined;
  return execute('test', script, collectionId, { iterationData, localVariables, response, request, signal, info });
}
