// Must stay the first import: it takes the network away before any library (axios) captures fetch at load.
import './lockdown';
import { assert, expect, config as chaiConfig } from 'chai';
import _ from 'lodash';
import { v4 as uuidv4 } from 'uuid';
import CryptoJS from 'crypto-js';
import Ajv from 'ajv';
import * as uuidLib from 'uuid';
import { buildRequest, buildResponse, requestMods } from './pmApi';
import { expressRequest, expressResponse } from './expressApi';
import { netApi } from './netApi';
import { expandVariables, SCOPE_ORDER } from '../utils/dynamicVars';
import { xml2Json, xpath } from '../utils/xml';
// R6-BLOCKED-ROW-CUT: a failed pm.expect names the whole value (chai cuts it at 40 characters by default).
chaiConfig.truncateThreshold = 0;

const MAX_LOG_LEN = 10000;
const MAX_CONSOLE_LINES = 1000;
const MAX_TESTS = 1000;

// Console arguments are turned into strings inside the worker: Symbols,
// functions and DOM-like objects can't be structured-cloned by postMessage,
// and circular objects break JSON.stringify on the host.
function safeString(value: any): string {
  let out: string;
  try {
    if (typeof value === 'string') out = value;
    else if (typeof value === 'symbol' || typeof value === 'function' || value === undefined) out = String(value);
    else if (typeof value === 'bigint') out = `${value}n`;
    else if (value && typeof value === 'object') {
      const seen = new WeakSet();
      out = JSON.stringify(value, (_k, v) => {
        if (typeof v === 'bigint') return `${v}n`;
        if (typeof v === 'symbol' || typeof v === 'function') return String(v);
        if (v && typeof v === 'object') {
          if (seen.has(v)) return '[Circular]';
          seen.add(v);
        }
        return v;
      });
    } else out = String(value);
  } catch {
    try { out = String(value); } catch { out = '[unserializable]'; }
  }
  return out.length > MAX_LOG_LEN ? out.slice(0, MAX_LOG_LEN) + '… [truncated]' : out;
}

// require() / pm.require(): the libraries already bundled. Add more here only when a script needs them.
const MODULES: Record<string, any> = {
  lodash: _, uuid: uuidLib, 'crypto-js': CryptoJS, chai: { assert, expect }, ajv: Ajv,
};
const requireModule = (name: string) => {
  const key = String(name).replace(/^node:/, '');
  if (Object.prototype.hasOwnProperty.call(MODULES, key)) return MODULES[key];
  throw new Error(`Cannot find module '${name}'. Available: ${Object.keys(MODULES).join(', ')}`);
};

const callbacks = new Map<string, (err: any, res: any) => void>();
// Variable names the script has read, shown when its request needs the user's approval (a hint, UX-G11).
const reads = new Set<string>();
/** The variables whose value appears in the request the script reads: after a Send it holds them resolved. */
function namesIn(request: any, states: Record<string, any>[]): string[] {
  const texts: string[] = [];
  const walk = (v: any) => {
    if (typeof v === 'string') {
      texts.push(v);
      // As the value is written in a URL, a urlencoded body or Basic auth.
      try { texts.push(decodeURIComponent(v.replace(/\+/g, ' '))); } catch { /* not encoded */ }
      const basic = /^Basic ([A-Za-z0-9+/=]+)$/.exec(v);
      if (basic) try { texts.push(atob(basic[1])); } catch { /* not base64 */ }
    } else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(request);
  // shortcut: values under 3 characters are not matched (they appear in any request by chance).
  return states.flatMap((s) => Object.keys(s).filter((k) => typeof s[k] === 'string' && s[k].length >= 3 && texts.some((t) => t.includes(s[k]))));
}
// Set by the running script: an error thrown after it returned (a pm.sendRequest callback) goes to its Console.
let reportAsyncError: (err: any) => void = () => {};

// axios and fetch for scripts: the same host request as pm.sendRequest, as a promise of the transport response.
const net = netApi((request) => new Promise((resolve, reject) => {
  const id = uuidv4();
  callbacks.set(id, (err, res) => (err ? reject(new Error(String(err))) : resolve(res)));
  postMessage({ type: 'sendRequest', id, request, reads: [...reads] });
}));
MODULES.axios = net.axios;

self.onmessage = async (e) => {
  const data = e.data;

  if (data.type === 'sendRequestResult') {
    const cb = callbacks.get(data.id);
    if (cb) {
      callbacks.delete(data.id);
      // Postman's (err, res): a refused or failed request passes an Error. A throw in the callback is a Console error.
      try {
        if (data.error) cb(new Error(String(data.error)), null);
        else {
          const resObj = { ...data.response };
          resObj.json = () => typeof resObj.body === 'string' ? JSON.parse(resObj.body) : resObj.body;
          resObj.text = () => typeof resObj.body === 'string' ? resObj.body : JSON.stringify(resObj.body);
          cb(null, resObj);
        }
      } catch (err: any) {
        reportAsyncError(err);
      }
    }
    return;
  }

  if (data.type === 'run') {
    const { script, request, response, variables, info } = data;
    
    let testResults: Array<{ name: string; passed: boolean; error?: string }> = [];
    reads.clear();
    let variableWrites: Array<{ scope: string; action: string; key: string; value: any }> = [];
    let consoleLines: Array<{ level: string; args: any[] }> = [];
    let visualizer: { template: string; data?: any } | undefined;

    // In-run copies so a get() after a set()/unset() in the same script sees
    // the change (the real stores are only updated by the host afterwards).
    const envState: Record<string, any> = { ...(variables?.environment || {}) };
    const globState: Record<string, any> = { ...(variables?.globals || {}) };
    const localState: Record<string, any> = { ...(variables?.local || {}) };
    const collState: Record<string, any> = { ...(variables?.collection || {}) };
    const dataState: Record<string, any> = { ...(variables?.data || {}) };
    // The user's Personal variables. An empty one is "not filled in yet": it counts only when no other scope has the name.
    const profileState: Record<string, any> = {};
    const emptyPersonal: Record<string, any> = {};
    for (const [k, v] of Object.entries(variables?.profile || {})) (v === '' ? emptyPersonal : profileState)[k] = v;
    // The same precedence as {{var}} on Send, strongest first.
    const byScope = { profile: profileState, environment: envState, collection: collState, global: globState };
    const chain = [localState, dataState, ...SCOPE_ORDER.map((s) => byScope[s]), emptyPersonal];
    const has = (s: Record<string, any>, k: string) => Object.prototype.hasOwnProperty.call(s, k);
    // File variables arrive as a description ({ type: 'file', name, size, sha256, contentType }): read-only, never text.
    const isFile = (v: any) => !!v && typeof v === 'object' && v.type === 'file';
    for (const s of [envState, globState]) for (const v of Object.values(s)) if (isFile(v)) Object.freeze(v);
    const replaceDeep = (v: any, lookup: (k: string) => { found: boolean; value?: any }): any => {
      if (typeof v === 'string') {
        // Nested {{vars}} inside a value resolve too (same lookup, cycle-safe).
        return expandVariables(v, (k) => { const r = lookup(k); return r.found ? String(r.value) : undefined; });
      }
      if (Array.isArray(v)) return v.map((x) => replaceDeep(x, lookup));
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, replaceDeep(x, lookup)]));
      return v;
    };
    const readAll = (state: Record<string, any>) => Object.keys(state).forEach((k) => reads.add(k));
    let requestRead = false;
    const readRequest = () => {
      if (!requestRead && request) namesIn(request, chain).forEach((n) => reads.add(n));
      requestRead = true;
    };
    const readers = (states: Record<string, any>[]) => ({
      get: (key: string) => { const s = states.find((x) => has(x, key)); if (s) reads.add(key); return s?.[key]; },
      has: (key: string) => states.some((s) => has(s, key)),
      toObject: () => { states.forEach(readAll); return Object.assign({}, ...[...states].reverse()); },
      replaceIn: (tpl: any) => replaceDeep(tpl, (k) => { const s = states.find((x) => has(x, k)); if (s) reads.add(k); return s && !isFile(s[k]) ? { found: true, value: s[k] } : { found: false }; }),
    });
    // Environment, globals and collection: a name the user has in Personal reads and writes the Personal one (the host
    // applies the same rule to the writes), so one shared script keeps each person's own token.
    const isPersonal = (key: string) => has(profileState, key) || has(emptyPersonal, key);
    const setPersonal = (key: string, value: any) => {
      delete profileState[key];
      delete emptyPersonal[key];
      (value === '' ? emptyPersonal : profileState)[key] = value;
    };
    const makeScope = (scope: string, state: Record<string, any>, readFrom?: Record<string, any>[]) => ({
      ...readers(readFrom ?? [profileState, state]),
      // Only the scope's own names, so a loop that unsets them all does not empty the rest of Personal.
      ...(readFrom ? {} : { toObject: () => { readAll(state); return Object.fromEntries(Object.keys(state).map((k) => [k, has(profileState, k) ? profileState[k] : state[k]])); } }),
      set: (key: string, value: any) => {
        if (!readFrom && isPersonal(key)) setPersonal(key, value);
        else state[key] = value;
        variableWrites.push({ scope, action: 'set', key, value });
      },
      unset: (key: string) => {
        if (!readFrom && isPersonal(key)) setPersonal(key, '');
        else delete state[key];
        variableWrites.push({ scope, action: 'unset', key, value: undefined });
      },
      clear: () => {
        Object.keys(state).forEach((k) => delete state[k]);
        variableWrites.push({ scope, action: 'clear', key: '', value: undefined });
      },
    });
    const iterationData = {
      ...readers([dataState]),
      toJSON: () => { readAll(dataState); return { values: Object.entries(dataState).map(([key, value]) => ({ key, value })) }; },
      unset: (key: string) => { delete dataState[key]; variableWrites.push({ scope: 'data', action: 'unset', key, value: undefined }); },
    };

    // pm.request / pm.response follow the Postman SDK (see pmApi.ts). The request is mutable in
    // pre-request (changes go back to the host as requestMods) and the sent request in post-response.
    const pmRequest = request ? buildRequest(request) : undefined;
    const pmResponse = response ? buildResponse(response, pmRequest) : undefined;
    if (pmResponse) Object.defineProperty(pmResponse, 'originalRequest', { get: () => { readRequest(); return pmRequest; } });

    // A flood of console lines or tests would freeze the app's Console: keep the first ones, count the rest.
    let droppedLines = 0;
    const logLine = (level: string, args: any[]) => {
      if (consoleLines.length < MAX_CONSOLE_LINES) consoleLines.push({ level, args: args.map(safeString) });
      else droppedLines++;
    };
    reportAsyncError = (err: any) => logLine('error', [err instanceof Error ? `${err.name}: ${err.message}` : err]);

    let testIndex = 0;
    const test: any = (name: string, fn: () => void) => {
      testIndex++;
      try {
        fn();
        if (testResults.length < MAX_TESTS) testResults.push({ name, passed: true });
      } catch (err: any) {
        if (testResults.length < MAX_TESTS) testResults.push({ name, passed: false, error: err.message });
      }
      return pm;
    };
    // shortcut: a skipped test is counted in index() but not listed in the results.
    test.skip = () => { testIndex++; return pm; };
    test.index = () => testIndex;

    const setNextRequest = (requestNameOrId: string | null) => {
      variableWrites.push({ scope: 'reqSpace', action: 'setNextRequest', key: 'nextRequest', value: requestNameOrId });
    };
    const pm: any = {
      environment: makeScope('environment', envState),
      globals: makeScope('globals', globState),
      collectionVariables: makeScope('collection', collState),
      variables: makeScope('local', localState, chain),
      iterationData,
      // Postman's pm.info: the request being run and where the run is.
      info: { requestName: request?.name ?? '', requestId: request?.id ?? '', iteration: info?.iteration ?? 0, iterationCount: info?.iterationCount ?? 1, eventName: info?.eventName ?? (response ? 'test' : 'prerequest') },
      execution: { setNextRequest: (requestNameOrId: string | null) => setNextRequest(requestNameOrId) },
      // No cookie jar in the sandbox: every method says so instead of failing with "undefined".
      cookies: Object.fromEntries(['get', 'set', 'has', 'unset', 'clear', 'jar', 'toObject'].map((m) => [m, () => { throw new Error('pm.cookies is not supported in reqSpace yet'); }])),
      get request() { readRequest(); return pmRequest; },
      response: pmResponse,
      test,
      expect: expect,
      require: requireModule,
      sendRequest: (req: any, callback: (err: any, res: any) => void) => {
         const id = uuidv4();
         callbacks.set(id, callback);
         postMessage({ type: 'sendRequest', id, request: req, reads: [...reads] });
      },
      visualizer: {
        set: (template: string, data?: any) => {
          visualizer = { template, data };
        }
      }
    };

    // Express-style middleware: use((req, res, next) => ...). Collection, folder and request scripts are joined
    // in that order, so their middleware runs in that order; each runs only when the one before calls next().
    const middlewares: Array<(req: any, res: any, next: (err?: any) => void) => any> = [];
    const use = (fn: any) => {
      if (typeof fn !== 'function') throw new TypeError('use() needs a function (req, res, next) => { ... }');
      // The middleware gets the request: recorded now, before the script can send anything.
      readRequest();
      middlewares.push(fn);
    };

    // The script's timers, so a middleware that calls next() from a setTimeout is waited for.
    const timers = new Set<any>();
    const scriptSetTimeout = (fn: any, ms?: number, ...args: any[]) => {
      const id = setTimeout(() => { timers.delete(id); if (typeof fn === 'function') fn(...args); }, ms);
      timers.add(id);
      return id;
    };
    const scriptClearTimeout = (id: any) => { timers.delete(id); clearTimeout(id); };

    const sandboxScope = {
      pm,
      use,
      setTimeout: scriptSetTimeout,
      clearTimeout: scriptClearTimeout,
      app: { use },
      axios: net.axios,
      fetch: net.fetch,
      reqSpace: {
        setNextRequest
      },
      req: {
        headers: {
          set: (name: string, value: any) => variableWrites.push({ scope: 'header', action: 'set', key: name, value }),
          remove: (name: string) => variableWrites.push({ scope: 'header', action: 'remove', key: name, value: undefined }),
          get: (name: string) => { readRequest(); return request?.headers?.[name] || request?.header?.[name]; }
        },
        variables: {
          set: (key: string, value: any) => { localState[key] = value; variableWrites.push({ scope: 'local', action: 'set', key, value }); },
          get: (key: string) => { if (has(localState, key)) reads.add(key); return localState[key]; }
        }
      },
      console: {
        // 'log' (not 'info') — these levels are fed straight into
        // ConsoleLogEntry.type, whose union is request | log | error | warn.
        log: (...args: any[]) => logLine('log', args),
        warn: (...args: any[]) => logLine('warn', args),
        error: (...args: any[]) => logLine('error', args),
      },
      require: requireModule,
      // Postman's xml2Json, and XPath 1.0 over the same XML (namespaces: see utils/xml.ts).
      xml2Json,
      xpath,
    };

    const keys = Object.keys(sandboxScope);
    const values = Object.values(sandboxScope);

    try {
      const fn = new Function(...keys, `
        try {
          ${script}
        } catch(e) {
          throw e;
        }
      `);

      fn(...values);

      // The middleware chain (when the script registered any).
      let chainDone = middlewares.length === 0;
      let chainError: any;
      let current = { returned: true, nextCalled: true };
      const express = middlewares.length ? expressRequest(pmRequest || buildRequest({ url: '', method: 'GET', headers: {} })) : undefined;
      if (express) {
        const locals: Record<string, any> = {};
        const res = pmResponse ? expressResponse(pmResponse, locals) : { locals };
        const fail = (err: any) => { if (!chainDone) { chainError = err ?? new Error('Middleware failed'); chainDone = true; } };
        const step = (i: number) => {
          if (chainDone) return;
          if (i >= middlewares.length) { chainDone = true; return; }
          const me = { returned: false, nextCalled: false };
          current = me;
          const next = (err?: any) => {
            if (me.nextCalled) return;
            me.nextCalled = true;
            if (err && err !== 'route') fail(err); else step(i + 1);
          };
          try {
            const out = middlewares[i](express.req, res, next);
            if (out && typeof out.then === 'function') out.then(() => { me.returned = true; }, (err: any) => { me.returned = true; fail(err); });
            else me.returned = true;
          } catch (err) {
            me.returned = true;
            fail(err);
          }
        };
        step(0);
      }

      // pm.sendRequest callbacks and async middleware finish later: post the result once nothing is pending.
      // A middleware that returns without calling next() ends the chain (the rest is skipped).
      const checkDone = () => {
        const chainSettled = chainDone || (current.returned && !current.nextCalled && timers.size === 0);
        if (callbacks.size === 0 && chainSettled) {
          if (chainError) {
            postMessage({ type: 'error', error: chainError?.message ?? String(chainError) });
            return;
          }
          try {
            if (express && pmRequest && !response) express.apply();
          } catch (err: any) {
            postMessage({ type: 'error', error: err.message });
            return;
          }
          if (droppedLines) consoleLines.push({ level: 'warn', args: [`${droppedLines} more console lines not shown (limit ${MAX_CONSOLE_LINES})`] });
          postMessage({ type: 'result', variableWrites, testResults, consoleLines, visualizer, requestMods: pmRequest && !response ? requestMods(pmRequest) : undefined });
        } else {
          setTimeout(checkDone, 50);
        }
      };
      // axios starts its request a few promise ticks after the call: let them run before the first check.
      await new Promise((r) => setTimeout(r, 0));
      checkDone();

    } catch (err: any) {
      postMessage({ type: 'error', error: err.message });
    }
  }
};
