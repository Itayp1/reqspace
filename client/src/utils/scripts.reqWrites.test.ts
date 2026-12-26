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
import { scriptHostChangeBlocked } from './scriptHost';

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

describe('a pre-request script that changes the request host (SEC-H2)', () => {
  const asked: string[] = [];
  const check = (own: string, sent: string, ok = false) => scriptHostChangeBlocked(own, sent, async (url) => { asked.push(url); return ok; });

  it('does not ask when only the path, the query or the scheme of the same host changes', async () => {
    asked.length = 0;
    expect(await check('https://api.example.com/a', 'https://API.example.com:443/b?x=1')).toBeNull();
    expect(await check('http://api.example.com/a', 'https://api.example.com/a')).toBeNull();
    expect(await check('localhost:9000/a', 'http://localhost:9000/b')).toBeNull();
    expect(asked).toEqual([]);
  });

  it('asks for another host or port, however it is written, and blocks on no', async () => {
    for (const [sent, host] of [
      ['https://other.test/a', 'other.test'],
      ['https://api.example.com:8443/a', 'api.example.com:8443'],
      ['//other.test/a', 'other.test'],
      [' \\\\other.test/a', 'other.test'],
      ['other.test/a', 'other.test'],
      ['https://api.example.com@other.test/a', 'other.test'],
    ]) expect(await check('https://api.example.com/a', sent)).toContain(`to ${host},`);
    expect(await check('{{unset}}/a', 'https://other.test/a')).toContain('other.test');
  });

  it('sends when the host is allowed', async () => {
    expect(await check('https://api.example.com/', 'https://other.test/', true)).toBeNull();
  });
});
