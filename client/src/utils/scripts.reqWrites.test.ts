import { describe, it, expect, vi } from 'vitest';

vi.mock('../sandbox/worker?worker', () => {
  return {
    default: class SandboxWorker {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      postMessage() {
        this.onmessage?.({
          data: {
            type: 'result',
            variableWrites: [
              { scope: 'header', action: 'set', key: 'X-Collection-Script', value: 'from-script' },
              { scope: 'local', action: 'set', key: 'colVar', value: 'alpha' },
            ],
            testResults: [],
            consoleLines: [],
          },
        });
      }
      terminate() {}
    },
  };
});

vi.mock('../store/consoleStore', () => ({
  useConsoleStore: { getState: () => ({ addLog: vi.fn() }) },
}));

vi.mock('../store/environmentStore', () => ({
  useEnvironmentStore: {
    getState: () => ({
      environments: [],
      activeEnvironmentId: null,
      globalEnvironment: null,
      localVariables: [],
    }),
  },
}));

vi.mock('../store/collectionStore', () => ({
  useCollectionStore: { getState: () => ({ collections: [] }) },
}));

vi.mock('../transport', () => ({
  sendRequest: vi.fn(),
}));

import { runPreRequestScript } from './scripts';
import { prepareRequest } from './prepareRequest';

describe('pre-request req writes', () => {
  it('lowercases header writes and sets local variables for the send', async () => {
    const localVariables = new Map<string, string>();
    const result = await runPreRequestScript('req.headers.set("X-Collection-Script", "from-script")', undefined, undefined, localVariables);

    expect(result?.headerWrites).toEqual({ 'x-collection-script': 'from-script' });
    expect(localVariables.get('colVar')).toBe('alpha');
  });
});

describe('pre-request body (SEC-H1)', () => {
  it('refuses an object body from a script: the request\'s own body is sent', async () => {
    const request: any = { method: 'POST', url: 'https://api.example.com/', headers: [], body: { mode: 'raw', rawLanguage: 'text', raw: 'own' } };
    const ctx: any = { resolve: (v: string) => v, settings: {}, folders: [], mods: { body: { _isFormData: true, items: [] } } };
    expect((await prepareRequest(request, ctx)).payload.body).toBe('own');
    ctx.mods.body = 'from-script';
    expect((await prepareRequest(request, ctx)).payload.body).toBe('from-script');
  });
});
