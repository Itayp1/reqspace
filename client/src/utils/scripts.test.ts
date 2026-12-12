import { describe, it, expect, vi } from 'vitest';
import { runPreRequestScript, runTestScript } from './scripts';
import { resolveAllVariables } from './variables';

const { terminate, toWorker, send } = vi.hoisted(() => ({ terminate: vi.fn(), toWorker: [] as any[], send: vi.fn() }));

// pm.sendRequest from the scripts below: the transport never answers unless a test says so.
vi.mock('../transport', () => ({ sendRequest: (r: any) => send(r) }));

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
    expect((await run)?.testResults).toEqual([{ name: 'Script Execution', passed: false, error: 'Script timed out after 10 seconds' }]);
    vi.useRealTimers();
  });

  it('is terminated at once by Cancel', async () => {
    terminate.mockClear();
    const cancel = new AbortController();
    const run = runTestScript('while(true){}', undefined, undefined, undefined, undefined, undefined, cancel.signal);
    cancel.abort();
    expect(terminate).toHaveBeenCalled();
    expect((await run)?.testResults).toEqual([{ name: 'Script Execution', passed: false, error: 'Canceled' }]);
  });
});

describe('[PENTEST] the host does not trust what a script posts', () => {
  it('a malformed result message fails the script instead of hanging it', async () => {
    terminate.mockClear();
    const r = await Promise.race([runPreRequestScript('forged-result'), new Promise((res) => setTimeout(() => res('hung'), 500))]);
    expect(r).not.toBe('hung');
    expect((r as any).testResults[0]).toMatchObject({ name: 'Script Execution', passed: false });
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
    expect((r as any).testResults[0]).toMatchObject({ name: 'Script Execution', passed: false });
    expect(send.mock.calls[0][0].timeout).toBeGreaterThan(0);
  });
});
