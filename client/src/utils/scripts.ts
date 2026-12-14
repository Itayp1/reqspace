import SandboxWorker from '../sandbox/worker?worker';
import { useEnvironmentStore } from '../store/environmentStore';
import { scopeLists, writeSessionCollection } from './variables';
import { useConsoleStore } from '../store/consoleStore';
import { sendRequest } from '../transport';
import { askScriptHost, useScriptHostStore } from '../store/scriptHostStore';
import { executeScript, type ScriptHost, type ScriptOptions, type ScriptWorker, type SandboxRequest } from './scriptHost';

export { diffRequestMods, type SandboxRequest } from './scriptHost';

/** The app's side of the sandbox: a Web Worker, the transport, the Console and the variable stores. */
function appHost(collectionId?: string): ScriptHost {
  return {
    createWorker: () => new SandboxWorker() as unknown as ScriptWorker,
    send: (request) => sendRequest(request),
    checkHost: askScriptHost,
    allowedHosts: () => useScriptHostStore.getState().hosts.map((h) => h.host),
    log: (level, message) => useConsoleStore.getState().addLog({ type: level as any, message }),
    scopes: () => scopeLists(collectionId),
    writeCollection: (action, key, value) => writeSessionCollection(collectionId, action, key, value),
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
