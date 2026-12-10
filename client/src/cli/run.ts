/**
 * The command-line side of a collection run. Preparation, variables, auth, the pm API, the pass rules and the
 * reports are the app's own modules; only the order of calls lives here (as in CollectionRunnerModal).
 */
import type { ParsedCollection, ParsedFolder, ParsedRequest } from '../../../server/src/utils/postmanCollection';
import type { TransportRequest, TransportResponse } from '../transport/types';
import { prepareRequest, scriptChain, scriptRequest, type PreparableRequest, type RequestFolder, type RequestGroup } from '../utils/prepareRequest';
import { diffRequestMods, executeScript, type ScriptHost, type ScriptResult, type ScriptWorker } from '../utils/scriptHost';
import { resolveText, scopeValues, varMap, type ScopeLists } from '../utils/varScopes';
import { jumpIndex, requestPassed, type RunResult, type RunTest } from '../utils/runReport';

export interface RunInput {
  collection: ParsedCollection;
  global: any[];
  environment: any[];
  profile: any[];
  data: Record<string, any>[];
  iterations: number;
  delayMs: number;
  settings: { followRedirects: boolean; verifySsl: boolean; timeout: number };
}

export interface RunIo {
  send: (request: TransportRequest) => Promise<TransportResponse>;
  createWorker: () => ScriptWorker;
  log: (level: string, message: string) => void;
  onResult: (result: RunResult) => void;
}

type Item = PreparableRequest & RequestGroup & { _id: string };

/** setNextRequest can loop for ever; a CI job must end. */
const MAX_REQUESTS_PER_ITERATION = 10_000;

/** The tree as the app holds it: folders with parent ids, requests in the order of the file. */
function flatten(items: Array<ParsedFolder | ParsedRequest>) {
  const folders: RequestFolder[] = [];
  const requests: Item[] = [];
  let n = 0;
  const walk = (list: Array<ParsedFolder | ParsedRequest>, parentFolderId: string | null) => {
    for (const item of list) {
      const _id = String(++n);
      if (item.kind === 'folder') {
        folders.push({ _id, parentFolderId, auth: item.auth as any, preRequestScript: item.preRequestScript, testScript: item.testScript });
        walk(item.items, _id);
      } else {
        requests.push({ ...(item as any), _id, folderId: parentFolderId });
      }
    }
  };
  walk(items, null);
  return { folders, requests };
}

const noFile = (name: string): never => {
  throw new Error(`"${name}" is a file field: a collection file does not carry files, so it cannot be sent from the command line`);
};

export async function runCollection(input: RunInput, io: RunIo): Promise<RunResult[]> {
  const { folders, requests } = flatten(input.collection.items);
  const collection: RequestGroup = { auth: input.collection.auth as any, preRequestScript: input.collection.preRequestScript, testScript: input.collection.testScript };
  const localVariables = new Map<string, string>();
  const lists: Record<'global' | 'environment' | 'profile' | 'collection', any[]> = {
    global: input.global, environment: input.environment, profile: input.profile, collection: input.collection.variables,
  };
  const host: ScriptHost = {
    createWorker: io.createWorker,
    send: (request) => io.send({ ...input.settings, ...request }),
    log: io.log,
    scopes: (): ScopeLists => lists,
    readScope: (scope) => lists[scope],
    writeScope: (scope, variables) => { lists[scope] = variables; },
  };

  const results: RunResult[] = [];
  for (let iteration = 0; iteration < input.iterations; iteration++) {
    const iterationData = { ...(input.data[iteration] || {}) };
    const first = results.length;
    for (const r of requests) {
      results.push({ requestId: r._id, name: input.iterations > 1 ? `${r.name} (Iter ${iteration + 1})` : r.name!, method: r.method || 'GET', url: r.url, iteration: iteration + 1 });
    }
    let executed = 0;
    for (let i = 0; i < requests.length; i++) {
      const req = requests[i];
      // A request reached again through setNextRequest gets a row of its own, so an earlier failure stays.
      let row = results[first + i];
      if (row.status !== undefined) results.push(row = { requestId: row.requestId, name: row.name, method: row.method, url: row.url, iteration: row.iteration });
      if (++executed > MAX_REQUESTS_PER_ITERATION) {
        Object.assign(row, { status: 0, time: 0, passed: false, error: `Stopped: more than ${MAX_REQUESTS_PER_ITERATION} requests in one iteration (a setNextRequest loop?)` });
        io.onResult(row);
        break;
      }
      let next: string | null | undefined;
      let preTests: RunTest[] = [];
      const start = Date.now();
      try {
        const scripts = scriptChain(req, collection, folders);
        const original = scriptRequest(req);
        let pre: ScriptResult | undefined;
        if (scripts.preRequest) {
          pre = await executeScript(host, 'pre-request', scripts.preRequest, { iterationData, localVariables, request: original });
          next = pre.nextRequest;
          preTests = pre.testResults;
        }
        const vars = () => varMap(scopeValues(lists, localVariables), iterationData, localVariables);
        const resolved = vars();
        const { payload } = await prepareRequest(req, {
          collection, folders,
          mods: diffRequestMods(original, pre?.requestMods),
          scriptHeaders: pre,
          resolve: (text, opts) => resolveText(text, resolved, { ...opts, onWarn: (m) => io.log('warn', m) }),
          settings: input.settings,
          filePart: async (key) => noFile(key),
          binaryBody: async (body) => noFile((body as any).binary?.filename || 'binary body'),
        });
        const res = await io.send(payload);
        const time = Date.now() - start;
        let tests: RunTest[] = [];
        if (scripts.test) {
          const post = await executeScript(host, 'test', scripts.test, {
            iterationData, localVariables,
            response: { status: res.status, statusText: res.statusText, headers: res.headers || {}, body: res.body || '', time },
            request: { ...original, url: payload.url, method: payload.method, headers: payload.headers || {}, body: typeof payload.body === 'string' ? payload.body : undefined },
          });
          if (post.nextRequest !== undefined) next = post.nextRequest;
          tests = post.testResults;
        }
        Object.assign(row, { status: res.status, statusText: res.statusText || 'OK', time, passed: requestPassed(res.status, tests, preTests), tests: [...preTests, ...tests] });
      } catch (err: any) {
        Object.assign(row, { status: 500, statusText: 'Error', time: 0, passed: false, error: err.message || String(err), tests: preTests });
      }
      io.onResult(row);
      if (next === null) break;
      i = jumpIndex(requests, i, next);
      if (input.delayMs > 0 && (i + 1 < requests.length || iteration + 1 < input.iterations)) {
        await new Promise((resolve) => setTimeout(resolve, input.delayMs));
      }
    }
  }
  return results;
}
