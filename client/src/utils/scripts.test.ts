import { describe, it, expect, vi } from 'vitest';
import { runPreRequestScript, runTestScript } from './scripts';
import { resolveAllVariables } from './variables';

const { terminate } = vi.hoisted(() => ({ terminate: vi.fn() }));

vi.mock('../sandbox/worker?worker', () => {
  return {
    default: class SandboxWorker {
      onmessage: any;
      postMessage(msg: any) {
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
