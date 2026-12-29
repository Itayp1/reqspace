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
import { connectionHostBlocked, scriptHostChangeBlocked, scriptSetHost, snapshotLocals } from './scriptHost';
import { undoPersonal, undoScriptWrites, writtenPersonal, writtenVariables } from './scriptVarWrites';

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

describe('a request host that comes from a script-written variable (SEC-H2)', () => {
  const row = (key: string, currentValue: string) => ({ key, initialValue: '', currentValue, enabled: true });
  const stored = [row('base', 'https://api.example.com'), row('p', 'x')];
  const written = (key: string, value: string) => writtenVariables(stored, { action: 'set', key, value });
  const from = (url: string, environment: any[], locals = new Map<string, string>()) => scriptSetHost(url, { environment }, locals);

  it('counts a script value only in the host or port', () => {
    const moved = written('base', 'https://other.test');
    expect(from('{{base}}/a', stored)).toBe(false);
    expect(from('{{base}}/a', moved)).toBe(true);
    expect(from('https://api.{{d}}:9/a', moved, new Map([['d', 'example.com']]))).toBe(true);
    expect(from('{{base}}{{p}}', written('p', '/b'))).toBe(false);
    expect(from('https://api.example.com/{{p}}?q={{p}}', written('p', 'y'))).toBe(false);
    expect(from('{{base}}/{{p}}', written('p', 'y'))).toBe(false);
    expect(scriptSetHost('https://{{h}}/', { collection: [{ key: 'h', value: 'other.test', enabled: true }] }, new Map(), undefined, new Set(['h']))).toBe(true);
  });

  it('stops counting after a hand edit, or when the script wrote the stored value back', () => {
    const moved = written('base', 'https://other.test');
    const edited = moved.map((v) => (v.key === 'base' ? { ...v, currentValue: 'https://mine.test' } : v));
    expect(from('{{base}}/a', edited)).toBe(false);
    expect(from('{{base}}/a', written('base', 'https://api.example.com'))).toBe(false);
  });

  it('asks for the same host when it comes from a script', async () => {
    expect(await scriptHostChangeBlocked('https://other.test/', 'https://other.test/', async () => false, true)).toContain('other.test');
  });

  it('sees a script value in the host of a socket or broker address, and asks about each broker', async () => {
    const moved = written('base', 'other.test');
    for (const url of ['ws://{{base}}/x', 'wss://{{base}}', 'kafka://ok.test:9092,{{base}}:9092', '{{base}}:9092']) expect(from(url, moved), url).toBe(true);
    expect(from('ws://ok.test/{{base}}', moved)).toBe(false);
    const asked: string[] = [];
    const allow = async (url: string) => { asked.push(new URL(url).host); return !url.includes('other'); };
    expect(await connectionHostBlocked('wss://ok.test/x', allow)).toBeNull();
    expect(await connectionHostBlocked('kafka://a.test:9092,other.test:9093', allow)).toContain('other.test:9093');
    expect(asked).toEqual(['ok.test', 'a.test:9092', 'other.test:9093']);
  });

  it('[PERSONAL-SET] counts a Personal value a script wrote, also after a reload, and undoes it when the send is stopped', () => {
    const before = [{ key: 'base', value: 'https://mine.test', enabled: true }, { key: 'n', value: '1', enabled: true }];
    const moved = JSON.parse(JSON.stringify(writtenPersonal(before, { action: 'set', key: 'base', value: 'https://other.test' })));
    const personal = (profile: any[]) => scriptSetHost('{{base}}/a', { profile }, new Map());
    expect(personal(before)).toBe(false);
    expect(personal(moved)).toBe(true);
    expect(undoPersonal(before, moved).map((v) => [v.key, v.value, !!v.setByScript])).toEqual([['base', 'https://mine.test', false], ['n', '1', false]]);
    const handEdit = moved.map((v: any) => (v.key === 'n' ? { ...v, value: '2' } : v));
    expect(undoPersonal(before, handEdit)[1].value).toBe('2');
  });

  it('drops what the script wrote when the send is stopped', () => {
    const after = writtenVariables(written('base', 'https://other.test'), { action: 'set', key: 'new', value: '1' });
    expect(undoScriptWrites(stored, after)).toEqual(stored);
    const locals = new Map([['a', '1']]);
    const undo = snapshotLocals(locals);
    locals.set('a', '2').set('b', '3');
    undo();
    expect([...locals]).toEqual([['a', '1']]);
  });
});
