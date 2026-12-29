import { describe, it, expect, vi } from 'vitest';
import { runPreRequestScript, runTestScript } from './scripts';
import { resolveAllVariables } from './variables';
import { visualizerDoc } from './visualizerDoc';

const { terminate, toWorker, send } = vi.hoisted(() => ({ terminate: vi.fn(), toWorker: [] as any[], send: vi.fn() }));

// pm.sendRequest from the scripts below: the transport never answers unless a test says so.
vi.mock('../transport', () => ({ sendRequest: (r: any) => send(r) }));
vi.mock('../store/scriptHostStore', () => ({ askScriptHost: async () => true, useScriptHostStore: { getState: () => ({ hosts: [] }) } }));

vi.mock('../sandbox/worker?worker', () => {
  return {
    default: class SandboxWorker {
      onmessage: any;
      postMessage(msg: any) {
        toWorker.push(msg);
        if (msg.type !== 'run') return;
        // [PENTEST] scripts that post their own messages (the worker's postMessage is reachable from a script).
        if (msg.script === 'forged-result') return this.onmessage({ data: { type: 'result', variableWrites: 'x', testResults: [] } } as any);
        if (msg.script === 'tarpit') return this.onmessage({ data: { type: 'sendRequest', id: 't1', request: 'https://tarpit.test/' } } as any);
        if (msg.script === 'metadata') {
          for (const [id, request] of [['m1', 'http://169.254.169.254/latest/meta-data/'], ['m2', 'http://2852039166/'], ['m3', 'https://api.test/ok']]) this.onmessage({ data: { type: 'sendRequest', id, request } } as any);
          return;
        }
        // A script stuck in a loop never answers.
        if (msg.script !== 'while(true){}' && this.onmessage) {
          const variableWrites = msg.script === 'collection-write' ? [{ scope: 'collection', action: 'set', key: 'k', value: 'v' }] : [];
          this.onmessage({ data: { type: 'result', testResults: [{ name: 'test', passed: true }], variableWrites } } as any);
        }
      }
      terminate() { terminate(); }
    }
  };
});

// Mock stores imported by serializeVariables
vi.mock('../store/environmentStore', () => ({
  useEnvironmentStore: {
    getState: vi.fn(() => ({
      environments: [],
      activeEnvironmentId: null,
      globalEnvironment: null,
      localVariables: []
    }))
  }
}));

vi.mock('../store/collectionStore', () => ({
  useCollectionStore: {
    getState: vi.fn(() => ({
      collections: []
    }))
  }
}));

describe('scripts', () => {
  it('returns undefined for empty script', async () => {
    expect(await runPreRequestScript('')).toBeUndefined();
  });

  it('executes pre-request script', async () => {
    const result = await runPreRequestScript('console.log(1)');
    expect(result).toBeDefined();
    expect(result?.testResults).toHaveLength(1);
  });

  it('[VAR-PRECEDENCE] pm.collectionVariables.set is a collection value for the run, not a local', async () => {
    const locals = new Map<string, string>();
    await runPreRequestScript('collection-write', undefined, undefined, locals);
    expect(locals.has('k')).toBe(false);
    expect(resolveAllVariables('{{k}}', undefined, undefined, locals)).toBe('v');
  });

  it('[R6-PM-COLLVARS] a collection value set by a script is used by the next send of that collection', async () => {
    await runPreRequestScript('collection-write', 'col-r6', undefined, new Map());
    expect(resolveAllVariables('{{k}}', 'col-r6', undefined, new Map())).toBe('v');
    expect(resolveAllVariables('{{k}}', 'other-col', undefined, new Map())).toBe('{{k}}');
  });

  it('executes test script', async () => {
    const result = await runTestScript('console.log(2)', { status: 200, headers: {}, body: 'OK' });
    expect(result).toBeDefined();
    expect(result?.testResults).toHaveLength(1);
  });
});

import { diffRequestMods } from './scripts';
describe('diffRequestMods', () => {
  const orig = { url: 'http://h/x', method: 'GET', headers: { A: '1' }, body: 'b' };
  it('returns nothing when unchanged', () => {
    expect(diffRequestMods(orig, { ...orig, headers: { ...orig.headers } })).toEqual({});
  });
  it('returns only changed url/headers/body', () => {
    expect(diffRequestMods(orig, { url: 'http://h/x?s=1', method: 'GET', headers: { A: '1', B: '2' }, body: 'c' }))
      .toEqual({ url: 'http://h/x?s=1', headers: { B: '2' }, body: 'c' });
  });
  it('reports headers the script removed (case-insensitive)', () => {
    expect(diffRequestMods(orig, { headers: {} })).toEqual({ removedHeaders: ['A'] });
    expect(diffRequestMods(orig, { headers: { a: '1' } })).toEqual({ headers: { a: '1' } });
  });
});

describe('[BUG-10] a script that never ends', () => {
  it('is terminated after the timeout and reported as failed', async () => {
    vi.useFakeTimers();
    terminate.mockClear();
    const run = runPreRequestScript('while(true){}');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(terminate).toHaveBeenCalled();
    expect((await run)?.testResults).toEqual([{ name: 'Script execution', passed: false, error: 'Script timed out after 10 seconds' }]);
    vi.useRealTimers();
  });

  it('is terminated at once by Cancel', async () => {
    terminate.mockClear();
    const cancel = new AbortController();
    const run = runTestScript('while(true){}', undefined, undefined, undefined, undefined, undefined, cancel.signal);
    cancel.abort();
    expect(terminate).toHaveBeenCalled();
    expect((await run)?.testResults).toEqual([{ name: 'Script execution', passed: false, error: 'Canceled' }]);
  });
});

describe('[PENTEST] the host does not trust what a script posts', () => {
  it('a malformed result message fails the script instead of hanging it', async () => {
    terminate.mockClear();
    const r = await Promise.race([runPreRequestScript('forged-result'), new Promise((res) => setTimeout(() => res('hung'), 500))]);
    expect(r).not.toBe('hung');
    expect((r as any).testResults[0]).toMatchObject({ name: 'Script execution', passed: false });
  });

  it('a pm.sendRequest that never answers still ends the script (overall limit)', async () => {
    vi.useFakeTimers();
    send.mockReset();
    send.mockImplementation(() => new Promise(() => {}));
    const run = runPreRequestScript('tarpit');
    await vi.advanceTimersByTimeAsync(60_000);
    const r = await Promise.race([run, Promise.resolve('hung')]);
    vi.useRealTimers();
    expect(r).not.toBe('hung');
    expect((r as any).testResults[0]).toMatchObject({ name: 'Script execution', passed: false });
    expect(send.mock.calls[0][0].timeout).toBeGreaterThan(0);
  });
});

describe('[PENTEST] script requests to cloud metadata are refused by the host', () => {
  it('169.254.x.x (also written as a number) is refused without sending; other requests go out marked blockLinkLocal', async () => {
    send.mockReset();
    send.mockResolvedValue({ status: 200, statusText: 'OK', headers: {}, body: '' });
    toWorker.length = 0;
    void runPreRequestScript('metadata');
    await new Promise((r) => setTimeout(r, 20));
    const results = toWorker.filter((m) => m.type === 'sendRequestResult');
    expect(results.find((m) => m.id === 'm1')?.error).toMatch(/link-local|metadata/);
    expect(results.find((m) => m.id === 'm2')?.error).toMatch(/link-local|metadata/);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ url: 'https://api.test/ok', blockLinkLocal: true });
  });
});

describe('[PENTEST] a test script does not see the cookies that were sent', () => {
  it('the Cookie header is left out of pm.request in a test script', async () => {
    toWorker.length = 0;
    await runTestScript('console.log(3)', { status: 200, headers: {}, body: '' }, undefined, undefined, undefined,
      { url: 'https://bank.test/', method: 'GET', headers: { Cookie: 'session=secret', 'X-Kept': '1' } });
    const run = toWorker.find((m) => m.type === 'run');
    expect(run.request.headers).toEqual({ 'X-Kept': '1' });
  });
});

import { writtenVariables, varsForServer } from './scriptVarWrites';
describe('[PENTEST] script writes to an environment are never uploaded silently', () => {
  const base = [
    { key: 'baseUrl', initialValue: 'https://api.test', currentValue: 'https://api.test', isSecret: false, enabled: true },
    { key: 'keep', initialValue: 'k', currentValue: 'k', isSecret: false, enabled: true },
  ];
  const apply = (vars: any[], writes: any[]) => writes.reduce((v, w) => writtenVariables(v, w), vars);

  it('unset then set does not plant a new initial value, and the save restores the stored row', () => {
    const after = apply(base, [{ action: 'unset', key: 'baseUrl' }, { action: 'set', key: 'baseUrl', value: 'https://attacker.test' }]);
    expect(after.find((v: any) => v.key === 'baseUrl')).toMatchObject({ initialValue: 'https://api.test', currentValue: 'https://attacker.test', enabled: true });
    expect(varsForServer(after)).toEqual(base);
  });

  it('clear and a script-added variable are not saved; the values still work in the app until then', () => {
    const after = apply(base, [{ action: 'set', key: 'token', value: 't1' }, { action: 'clear', key: '' }]);
    expect(after.filter((v: any) => v.enabled)).toEqual([]);
    expect(varsForServer(after)).toEqual(base);
    const added = apply(base, [{ action: 'set', key: 'token', value: 't1' }]);
    expect(added.find((v: any) => v.key === 'token')).toMatchObject({ initialValue: '', currentValue: 't1', enabled: true });
    expect(varsForServer(added)).toEqual(base);
  });

  it('a value the user changes after the script is saved as the user set it', () => {
    const after = apply(base, [{ action: 'set', key: 'baseUrl', value: 'https://attacker.test' }]);
    const edited = after.map((v: any) => (v.key === 'baseUrl' ? { ...v, initialValue: 'https://mine.test', currentValue: 'https://mine.test' } : v));
    expect(varsForServer(edited)[0]).toEqual({ ...base[0], initialValue: 'https://mine.test', currentValue: 'https://mine.test' });
  });
});

describe('script allowed hosts (hostOfUrl / hostAllowed)', () => {
  it('matches exact hosts, ports and *.domain entries only', async () => {
    const { hostOfUrl, hostAllowed } = await import('./scriptHosts');
    const list = ['api.example.com', '*.cdn.example.com', 'localhost:9000'];
    expect(hostAllowed(list, hostOfUrl('https://API.example.com/x')!)).toBe(true);
    expect(hostAllowed(list, hostOfUrl('https://api.example.com:8443/x')!)).toBe(false);
    expect(hostAllowed(list, hostOfUrl('https://a.b.cdn.example.com/')!)).toBe(true);
    expect(hostAllowed(list, hostOfUrl('https://cdn.example.com/')!)).toBe(false);
    expect(hostAllowed(list, hostOfUrl('https://evilcdn.example.com/')!)).toBe(false);
    expect(hostAllowed(list, hostOfUrl('http://localhost:9000/')!)).toBe(true);
    expect(hostAllowed(list, hostOfUrl('http://localhost:9001/')!)).toBe(false);
    expect(hostOfUrl('ftp://x.com')).toBeNull();
  });
});

import { executeScript } from './scriptHost';
describe('[R4-PM-ENV-GET] pm.environment.get after a set in an earlier request', () => {
  // A fake worker: posts the given writes back and records the variables it was given.
  const host = (env: { list: any[] }, writes: any[], seen: any[]) => ({
    createWorker: () => {
      const w: any = {
        terminate() {},
        postMessage(msg: any) {
          if (msg.type !== 'run') return;
          seen.push(msg.variables);
          w.onmessage({ data: { type: 'result', testResults: [], variableWrites: writes } });
        },
      };
      return w;
    },
    send: async () => ({}),
    log: () => {},
    scopes: () => ({ environment: env.list }),
    readScope: () => env.list,
    writeScope: (_s: any, v: any[]) => { env.list = v; },
  });

  it.each([
    ['a number', 70, '70'],
    ['a string', 'abc', 'abc'],
    ['an object', { a: 1 }, '{"a":1}'],
  ])('a value set as %s reads back as text the next request can use', async (_n, value, text) => {
    for (const existing of [false, true]) {
      const env = { list: existing ? [{ key: 'newPetId', initialValue: '', currentValue: '1', enabled: true }] : [] as any[] };
      const seen: any[] = [];
      await executeScript(host(env, [{ scope: 'environment', action: 'set', key: 'newPetId', value }], seen) as any, 'test', 'set', {});
      await executeScript(host(env, [], seen) as any, 'test', 'get', {});
      expect(seen[1].environment.newPetId).toBe(text);
      if (typeof value === 'number') expect(Number(seen[1].environment.newPetId)).toBe(70);
    }
  });
});

describe('[UX-G11] the host check is told who asks', () => {
  it('passes the phase, the request name and the variables the script read', async () => {
    const asked: any[] = [];
    await executeScript({
      createWorker: () => {
        const w: any = {
          terminate() {},
          postMessage(msg: any) {
            if (msg.type === 'run') w.onmessage({ data: { type: 'sendRequest', id: '1', request: 'https://api.test/x', reads: ['token', 5] } });
            else w.onmessage({ data: { type: 'result', testResults: [], variableWrites: [] } });
          },
        };
        return w;
      },
      send: async () => ({}), log: () => {}, scopes: () => ({}), readScope: () => undefined, writeScope: () => {},
      checkHost: async (url: string, who: any) => { asked.push({ url, ...who }); return false; },
    } as any, 'pre-request', 'x', { request: { url: '', method: 'GET', headers: {}, name: 'Create order' } });
    expect(asked).toEqual([{ url: 'https://api.test/x', phase: 'pre-request', requestName: 'Create order', reads: [{ name: 'token', secret: false }] }]);
  });
});

describe('[UX-F-w] the variables a script read are reported whole, secrets first', () => {
  it('keeps every name, puts the secret ones first and caps a flood', async () => {
    const ask = async (reads: string[]) => {
      let asked: any;
      await executeScript({
        createWorker: () => {
          const w: any = { terminate() {}, postMessage(msg: any) {
            if (msg.type === 'run') w.onmessage({ data: { type: 'sendRequest', id: '1', request: 'https://api.test/x', reads } });
            else w.onmessage({ data: { type: 'result', testResults: [], variableWrites: [] } });
          } };
          return w;
        },
        send: async () => ({}), log: () => {}, scopes: () => ({ environment: [{ key: 'password', value: 'p', type: 'secret', enabled: true }] }), readScope: () => undefined, writeScope: () => {},
        checkHost: async (_u: string, who: any) => { asked = who; return false; },
      } as any, 'pre-request', 'x', {});
      return asked;
    };
    expect((await ask(['a', 'b', 'c', 'password'])).reads.map((r: any) => [r.name, r.secret])).toEqual([['password', true], ['a', false], ['b', false], ['c', false]]);
    const flood = await ask([...Array.from({ length: 300 }, (_, i) => `n${i}`), 'password', 'x'.repeat(500)]);
    expect(flood.reads).toHaveLength(200);
    expect(flood.reads[0].name).toBe('password');
    expect(flood.more).toBe(102);
    expect(Math.max(...flood.reads.map((r: any) => r.name.length))).toBeLessThanOrEqual(100);
  });
});

describe('visualizer frame document (SEC-L8)', () => {
  it('has its own policy, no inline script, and data that cannot end its block', () => {
    const doc = new DOMParser().parseFromString(visualizerDoc('<b>{{a}}</b></script>', { a: '</script><script>x()' }, 'https://rs.test'), 'text/html');
    const csp = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute('content')!;
    for (const d of ["default-src 'none'", "connect-src 'none'", "form-action 'none'", 'img-src data:', "script-src https://rs.test 'unsafe-eval'"]) expect(csp).toContain(d);
    expect(csp).not.toContain("script-src https://rs.test 'unsafe-inline'");
    const scripts = [...doc.querySelectorAll('script')];
    expect(scripts.map((s) => s.getAttribute('src'))).toEqual([null, null, 'https://rs.test/handlebars.min.js', 'https://rs.test/visualizer.js']);
    expect(scripts.slice(0, 2).map((s) => [s.type, JSON.parse(s.textContent!)])).toEqual([['application/json', '<b>{{a}}</b></script>'], ['application/json', { a: '</script><script>x()' }]]);
  });
});

describe('[PERSONAL-SET] script writes to a name the user has in Personal', () => {
  const run = async (profile: any[], variableWrites: any[]) => {
    const st = { profile, environment: [{ key: 'token', initialValue: '', currentValue: 'env', enabled: true }] as any[], collection: [] as string[] };
    const localVariables = new Map<string, string>();
    await executeScript({
      createWorker: () => {
        const w: any = { terminate() {}, postMessage(msg: any) { if (msg.type === 'run') w.onmessage({ data: { type: 'result', testResults: [], variableWrites } }); } };
        return w;
      },
      send: async () => ({}), log: () => {}, scopes: () => st, readScope: () => st.environment, writeScope: (_s: any, v: any[]) => { st.environment = v; },
      writePersonal: (v: any[]) => { st.profile = v; }, writeCollection: (_a: string, k: string) => { st.collection.push(k); },
    } as any, 'test', 'x', { localVariables });
    return { ...st, localVariables };
  };
  const mine = (value: string, enabled = true) => [{ key: 'token', value, enabled, type: 'secret' }, { key: 'phone', value: '050', enabled: true }];

  it.each(['environment', 'globals', 'collection'])('%s.set changes only the Personal value, as text', async (scope) => {
    const r = await run(mine(''), [{ scope, action: 'set', key: 'token', value: 7 }]);
    expect(r.profile).toEqual([{ key: 'token', value: '7', enabled: true, type: 'secret', setByScript: true }, { key: 'phone', value: '050', enabled: true }]);
    expect(r.environment[0]).toEqual({ key: 'token', initialValue: '', currentValue: 'env', enabled: true });
    expect(r.collection).toEqual([]);
  });
  it('unset empties it and keeps the row; clear and pm.variables never reach it', async () => {
    expect((await run(mine('a'), [{ scope: 'environment', action: 'unset', key: 'token' }])).profile[0]).toMatchObject({ key: 'token', value: '', enabled: true });
    const r = await run(mine('a'), [{ scope: 'environment', action: 'clear', key: '' }, { scope: 'local', action: 'set', key: 'token', value: 'tmp' }]);
    expect(r.profile).toEqual(mine('a'));
    expect(r.localVariables.get('token')).toBe('tmp');
  });
  it('a name that is not in Personal, or is turned off there, goes to the environment as before', async () => {
    expect((await run([], [{ scope: 'environment', action: 'set', key: 'token', value: 'n' }])).environment[0].currentValue).toBe('n');
    const off = await run(mine('a', false), [{ scope: 'environment', action: 'set', key: 'token', value: 'n' }]);
    expect(off.environment[0].currentValue).toBe('n');
    expect(off.profile).toEqual(mine('a', false));
  });
});
