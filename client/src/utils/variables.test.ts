import { describe, it, expect, vi } from 'vitest';
import { resolveDynamicVars, resolveAllVariables, variableLookup, resolveWithSource, fileVariables, writeSessionCollection } from './variables';
import { readWatched } from './watch';
import { useConsoleStore } from '../store/consoleStore';
import { useFileStore, addTemp, removeTemp, tempOfFile } from '../store/fileStore';
import { prepareRequest } from './prepareRequest';

vi.mock('../store/environmentStore', () => {
  const v = (key: string, value: string, extra = {}) => ({ key, currentValue: value, enabled: true, ...extra });
  return {
    useEnvironmentStore: {
      getState: vi.fn(() => ({
        environments: [{ _id: 'env1', variables: [
          v('Urlpop', 'https://{{gateway}}/endpoint'),
          v('lvl1', '{{lvl2}}/one'), v('lvl2', '{{lvl3}}/two'), v('lvl3', 'three'),
          v('a', '{{b}}'), v('b', '{{a}}'),
          v('self', 'x{{self}}'),
          v('shared', 'env-shared'),
          v('withGuid', 'id-{{$guid}}'), v('hasSecret', 'Bearer {{tok}}'),
          v('fromProfile', '{{who}}@{{gateway}}'),
          { key: 'contract', type: 'file', enabled: true, file: { sha256: 'c'.repeat(64), name: 'contract.xml', size: 9, contentType: 'application/xml', mode: 'asis' } },
          v('wrapsFile', '<a>{{contract}}</a>'),
          ...Array.from({ length: 12 }, (_, i) => v(`deep${i}`, i === 11 ? 'bottom' : `{{deep${i + 1}}}`)),
        ] }],
        activeEnvironmentId: 'env1',
        globalEnvironment: { variables: [v('globalKey', 'globalVal'), v('gateway', 'gw.test'), v('tok', 's3cret', { isSecret: true }), v('contract', 'global-text'),
          { key: 'stamp', type: 'file', enabled: true, file: { name: 'stamp.png', contentType: 'image/png', mode: 'base64' } }, { key: 'offFile', type: 'file', enabled: false, file: { sha256: 'd'.repeat(64), name: 'x', size: 1, contentType: 'text/plain', mode: 'asis' } }] },
        userProfileVariables: [{ key: 'profileKey', value: 'profileVal', enabled: true }, { key: 'who', value: 'me', enabled: true }],
      }))
    }
  };
});

vi.mock('../store/collectionStore', () => ({
  useCollectionStore: {
    getState: vi.fn(() => ({
      collections: [{ _id: 'col1', variables: [{ key: 'colKey', value: 'colVal', enabled: true }, { key: 'gateway', value: 'col-gw.test', enabled: true }, { key: 'shared', value: 'col-shared', enabled: true }] }]
    }))
  }
}));

describe('variables', () => {
  it('resolves dynamic vars', () => {
    const text = 'hello {{$timestamp}}';
    const result = resolveDynamicVars(text);
    expect(result).not.toContain('{{$timestamp}}');
    expect(parseInt(result.split(' ')[1])).toBeGreaterThan(1000000);
  });

  it('resolves all variables', () => {
    const text = 'hello {{globalKey}} {{profileKey}} {{colKey}}';
    const result = resolveAllVariables(text, 'col1');
    expect(result).toBe('hello globalVal profileVal colVal');
  });

  it('[NESTED-VARS] resolves a variable whose value holds another variable, across scopes', () => {
    expect(resolveAllVariables('{{Urlpop}}')).toBe('https://gw.test/endpoint');
    expect(resolveAllVariables('{{fromProfile}}')).toBe('me@gw.test');
  });

  it('[NESTED-VARS] a nested reference uses the same precedence as a top-level one', () => {
    // The collection's gateway overrides the global one, also inside Urlpop's value.
    expect(resolveAllVariables('{{Urlpop}}', 'col1')).toBe('https://col-gw.test/endpoint');
    expect(resolveAllVariables('{{Urlpop}}', undefined, { gateway: 'iter.test' })).toBe('https://iter.test/endpoint');
    expect(resolveAllVariables('{{Urlpop}}', undefined, undefined, new Map([['gateway', 'local.test']]))).toBe('https://local.test/endpoint');
  });

  it('[NESTED-VARS] resolves three levels and dynamic variables inside values', () => {
    expect(resolveAllVariables('{{lvl1}}')).toBe('three/two/one');
    expect(resolveAllVariables('{{withGuid}}')).toMatch(/^id-[0-9a-f-]{36}$/);
  });

  it('[NESTED-VARS] a cycle or a too-deep chain does not hang: the token stays and the app Console warns', () => {
    expect(resolveAllVariables('{{a}}')).toBe('{{a}}');
    expect(resolveAllVariables('{{self}}')).toBe('x{{self}}');
    const warns = () => useConsoleStore.getState().logs.filter((l) => l.type === 'warn').map((l) => l.message).join('\n');
    expect(warns()).toContain('a → b → a');
    expect(resolveAllVariables('{{deep0}}')).toMatch(/\{\{deep\d+\}\}/);
    expect(warns()).toContain('nested more than 10 levels');
  });

  it('[NESTED-VARS-UX] resolveWithSource includes the collection scope, in the same precedence as sending', () => {
    // profile > environment > collection > global
    expect(resolveWithSource('gateway', 'col1').map((h) => `${h.scope}:${h.value}`)).toEqual(['collection:col-gw.test', 'global:gw.test']);
    expect(resolveWithSource('colKey', 'col1')[0]).toMatchObject({ scope: 'collection', value: 'colVal', secret: false });
    expect(resolveWithSource('who', 'col1').map((h) => h.scope)).toEqual(['profile']);
  });

  it('[VAR-PRECEDENCE] the environment beats the collection, which beats globals (Postman)', () => {
    expect(resolveAllVariables('{{shared}}', 'col1')).toBe('env-shared');
    expect(variableLookup('col1')('shared')).toBe('env-shared');
    expect(resolveWithSource('shared', 'col1').map((h) => `${h.scope}:${h.value}`)).toEqual(['environment:env-shared', 'collection:col-shared']);
  });

  it('[NESTED-VARS] keep() leaves a nested secret written as {{name}}; variableLookup gives the winning value', () => {
    expect(resolveAllVariables('{{hasSecret}}', undefined, undefined, undefined, { keep: (n: string) => n === 'tok' })).toBe('Bearer {{tok}}');
    expect(resolveAllVariables('{{hasSecret}}')).toBe('Bearer s3cret');
    expect(variableLookup('col1')('gateway')).toBe('col-gw.test');
    expect(variableLookup()('nope')).toBeUndefined();
  });

  it('[FILE-VARS] a file variable stays written as {{name}} and hides a text variable of a weaker scope', () => {
    // The environment's file row wins over the Global text row of the same name: the text is not used.
    expect(resolveAllVariables('<doc>{{contract}}</doc>')).toBe('<doc>{{contract}}</doc>');
    expect(resolveAllVariables('{{wrapsFile}}')).toBe('<a>{{contract}}</a>');
    expect(variableLookup()('contract')).toBeUndefined();
    const files = fileVariables();
    expect([...files.keys()].sort()).toEqual(['contract', 'stamp']); // a disabled row is not in force
    expect(files.get('contract')).toEqual({ type: 'file', sha256: 'c'.repeat(64), name: 'contract.xml', size: 9, contentType: 'application/xml', mode: 'asis' });
    expect(files.get('stamp')?.sha256).toBeUndefined(); // not set
    // Iteration data and runtime locals are text again: they win over the file row.
    expect(resolveAllVariables('{{contract}}', undefined, { contract: 'row' })).toBe('row');
    expect(fileVariables(undefined, undefined, new Map([['contract', 'local']])).has('contract')).toBe(false);
  });

  it('[FILE-VARS] temporary files are the lowest layer; a {{temp.x}} with no file here stops wire()', async () => {
    const pdf = new File(['%PDF'], 'invoice.pdf', { type: 'application/pdf' });
    expect(addTemp(pdf, 'invoice.pdf')).toBe('temp.invoice');
    expect(addTemp(new File(['2'], 'invoice.pdf'), 'invoice.pdf')).toBe('temp.invoice2'); // another file of that name
    expect(tempOfFile(pdf)).toBe('temp.invoice');
    expect(useFileStore.getState().temp['temp.invoice'].file).toBe(pdf); // the File itself, never a copy
    expect(fileVariables().get('temp.invoice')).toEqual({ type: 'file', name: 'invoice.pdf', size: 4, contentType: 'application/pdf', mode: 'base64', temp: 'temp.invoice' });
    // Any stored or runtime variable of that name wins over the temporary file.
    expect(fileVariables(undefined, { 'temp.invoice': 'row' }).has('temp.invoice')).toBe(false);
    expect(resolveAllVariables('{{temp.invoice}}')).toBe('{{temp.invoice}}');

    const ctx = (over: object = {}) => ({
      resolve: (t: string) => t, folders: [], settings: {}, filePart: async () => ({}), binaryBody: async () => undefined,
      files: () => fileVariables(), fileVarBytes: async (f: any) => new Uint8Array(await useFileStore.getState().temp[f.temp].file.arrayBuffer()), ...over,
    });
    const sent = await (await prepareRequest({ url: 'http://h/', body: { mode: 'raw', raw: '{"f":"{{temp.invoice}}"}' } as any }, ctx())).wire();
    expect(sent.body).toBe(`{"f":"${btoa('%PDF')}"}`);
    const gone = await prepareRequest({ url: 'http://h/', body: { mode: 'raw', raw: '{{temp.closed}}' } as any }, ctx());
    expect(gone.payload.body).toBe('{{temp.closed}}');
    await expect(gone.wire()).rejects.toMatchObject({ name: 'NotSentError', message: '{{temp.closed}} was a temporary file of a window that was closed or reloaded. Choose the file again.' });
    // With no file variables at all, the name still must not go out as text; the CLI has its own words.
    const cli = await prepareRequest({ url: 'http://h/?a={{temp.closed}}' }, ctx({ files: undefined, tempMissing: (n: string) => `"{{${n}}}" is a temporary file` }));
    await expect(cli.wire()).rejects.toThrow('"{{temp.closed}}" is a temporary file');
    // In a text body a temporary file is capped like a variable; an unreadable one says so.
    useFileStore.setState((st) => ({ temp: { ...st.temp, 'temp.big': { file: pdf, name: 'big.bin', size: 7 * 1024 * 1024, contentType: 'application/octet-stream', mode: 'base64' } } }));
    const big = await prepareRequest({ url: 'http://h/', body: { mode: 'raw', raw: '{{temp.big}}' } as any }, ctx());
    await expect(big.wire()).rejects.toThrow('{{temp.big}} is 7.0 MB: too big for a text body (6 MB). Use it in a file field.');
    const unreadable = await prepareRequest({ url: 'http://h/', body: { mode: 'raw', raw: '{{temp.invoice}}' } as any }, ctx({ fileVarBytes: async () => null }));
    await expect(unreadable.wire()).rejects.toThrow('The file for {{temp.invoice}} can no longer be read. Choose it again.');
    removeTemp('temp.invoice'); removeTemp('temp.invoice2'); removeTemp('temp.big');
    expect(fileVariables().has('temp.invoice')).toBe(false);
  });
});

describe('{{variables}} without quotes in a JSON body', () => {
  it('beautifies around them and keeps them as written; a quoted one stays a string', async () => {
    const { beautifyJsonWithVariables, maskJsonVariables } = await import('./jsonComments');
    expect(beautifyJsonWithVariables('{"Id":1,"Customer":{{phone}},"Name":"{{name}}" // note\n}')).toBe('{\n  "Id": 1,\n  "Customer": {{phone}},\n  "Name": "{{name}}"\n}');
    expect(() => JSON.parse(maskJsonVariables('{"a": {{n}}, "b": "{{s}}"}'))).not.toThrow();
    expect(() => beautifyJsonWithVariables('{"a": {{n}},}')).toThrow();
  });
});

describe('which variable values get quotes in a JSON body', () => {
  it('text does; numbers, true/false, null, objects and already-quoted values do not', async () => {
    const { isTextValue } = await import('./monacoVariables');
    expect(['abc', '', '05x', 'a b'].map(isTextValue)).toEqual([true, true, true, true]);
    expect(['5', '10.5', 'true', 'false', 'null', '{"a":1}', '[1]', '"abc"'].map(isTextValue)).toEqual([false, false, false, false, false, false, false, false]);
  });
});

describe('[BODY-VARS] the {{variables}} of a body text', () => {
  it('finds each token with its trimmed name and its offsets, and the one at a position (edges included)', async () => {
    const { variableTokens, tokenAt } = await import('./variableTokens');
    const text = '{"a":"{{ host }}",\n"b":{{x}}{{y}},"c":{{}},"d":"{{open"}';
    const tokens = variableTokens(text);
    expect(tokens.map((t) => t.name)).toEqual(['host', 'x', 'y']);
    expect(tokens.map((t) => text.slice(t.start, t.end))).toEqual(['{{ host }}', '{{x}}', '{{y}}']);
    const [host, x, y] = tokens;
    expect(tokenAt(tokens, host.start)?.name).toBe('host');
    expect(tokenAt(tokens, host.end)?.name).toBe('host');
    expect(tokenAt(tokens, x.end)?.name).toBe('y'); // where two tokens touch, the one that starts there
    expect(tokenAt(tokens, y.end)?.name).toBe('y');
    expect(tokenAt(tokens, host.start - 1)).toBeUndefined();
    expect(tokenAt(tokens, text.length)).toBeUndefined();
  });
});

describe('[BODY-VARS] saveVariable', () => {
  it('changes only the Current value of an existing variable; a new one gets both', async () => {
    const api = (await import('../api/axios')).default;
    const { useAuthStore } = await import('../store/authStore');
    const { useEnvironmentStore } = await import('../store/environmentStore');
    const { saveVariable } = await import('./saveVariable');
    useAuthStore.setState({ activeWorkspace: { _id: 'ws1' } as any });
    const state = { environments: [{ _id: 'env1', name: 'Dev', variables: [{ key: 'host', initialValue: 'shared', currentValue: 'old', enabled: true }] }], activeEnvironmentId: 'env1',
      globalEnvironment: { variables: [{ key: 'g', initialValue: 'gi', currentValue: 'gc', enabled: true }] }, userProfileVariables: [], applyEnvironmentUpserted: vi.fn(), setGlobalEnvironment: vi.fn() };
    const get = vi.mocked(useEnvironmentStore.getState);
    const before = get.getMockImplementation()!;
    get.mockImplementation(() => state as any);
    const put = vi.spyOn(api, 'put').mockResolvedValue({ data: {} } as any);
    try {
      await saveVariable('environment', 'host', 'new');
      expect((put.mock.lastCall![1] as any).variables).toEqual([{ key: 'host', initialValue: 'shared', currentValue: 'new', enabled: true }]);
      await saveVariable('global', 'g', 'new');
      expect((put.mock.lastCall![1] as any).variables[0]).toMatchObject({ initialValue: 'gi', currentValue: 'new' });
      await saveVariable('environment', 'added', 'v');
      expect((put.mock.lastCall![1] as any).variables[1]).toMatchObject({ key: 'added', initialValue: 'v', currentValue: 'v' });
    } finally { get.mockImplementation(before); put.mockRestore(); }
  });
});

describe('[PERSONAL-SET] Personal variables', () => {
  /** The environment store with this Personal list, for the length of `fn`. */
  const withPersonal = async (rows: any[], fn: (st: any) => Promise<void> | void) => {
    const { useEnvironmentStore } = await import('../store/environmentStore');
    const get = vi.mocked(useEnvironmentStore.getState);
    const before = get.getMockImplementation()!;
    const st: any = { ...before(), userProfileVariables: rows };
    st.setUserProfileVariables = (v: any[]) => { st.userProfileVariables = v; };
    get.mockImplementation(() => st);
    try { await fn(st); } finally { get.mockImplementation(before); }
  };
  const row = (key: string, value: string) => ({ key, value, enabled: true });

  it('an empty value gives way to the other scopes; alone it is still defined, and empty', () => withPersonal([row('shared', ''), row('alone', '')], () => {
    expect(resolveAllVariables('{{shared}}[{{alone}}]')).toBe('env-shared[]');
    expect(resolveWithSource('shared', 'col1').map((h) => h.scope)).toEqual(['environment', 'collection', 'profile']);
    expect(readWatched({ scope: 'profile', key: 'shared' })).toMatchObject({ value: '', overriddenBy: 'environment' });
  }));

  it('saves what a script wrote on top of the list the server has, one save for several writes', async () => {
    const api = (await import('../api/axios')).default;
    const { savePersonalFromScript } = await import('./saveVariable');
    let server: any[] = [row('token', ''), row('addedElsewhere', 'x')]; // another window added one
    const get = vi.spyOn(api, 'get').mockImplementation(async () => ({ data: { variables: server } }) as any);
    const put = vi.spyOn(api, 'put').mockImplementation(async (_u, b: any) => { server = JSON.parse(JSON.stringify(b.variables)); return { data: { variables: server } } as any; });
    try {
      await withPersonal([row('token', '')], async (st) => {
        for (const v of ['1', '2']) savePersonalFromScript(st.userProfileVariables.map((r: any) => ({ ...r, value: v, setByScript: true })));
        expect(st.userProfileVariables[0].value).toBe('2'); // in force before it is saved
        await vi.waitFor(() => expect(put).toHaveBeenCalled());
        await vi.waitFor(() => expect(st.userProfileVariables).toHaveLength(2));
        expect(put).toHaveBeenCalledTimes(1);
        expect(server).toEqual([{ ...row('token', '2'), setByScript: true }, row('addedElsewhere', 'x')]);
      });
    } finally { get.mockRestore(); put.mockRestore(); }
  });
});

describe('[WATCH] what a watched variable shows', () => {
  it('reads each source on its own and says which one wins', () => {
    expect(readWatched({ scope: 'profile', key: 'profileKey' })).toMatchObject({ state: 'on', value: 'profileVal', overriddenBy: undefined });
    expect(readWatched({ scope: 'collection', key: 'shared', collectionId: 'col1' }, 'col1')).toMatchObject({ value: 'col-shared', overriddenBy: 'environment' });
    expect(readWatched({ scope: 'global', key: 'gateway' }, 'col1')).toMatchObject({ value: 'gw.test', overriddenBy: 'collection' });
  });
  it('a collection the open request is not in is never "overridden"', () => {
    expect(readWatched({ scope: 'collection', key: 'shared', collectionId: 'col1' }, 'other').overriddenBy).toBeUndefined();
  });
  it('tells secret, file, turned off and not defined apart', () => {
    expect(readWatched({ scope: 'global', key: 'tok' }).secret).toBe(true);
    expect(readWatched({ scope: 'environment', key: 'contract' }).file?.name).toBe('contract.xml');
    expect(readWatched({ scope: 'global', key: 'offFile' }).state).toBe('off');
    expect(readWatched({ scope: 'environment', key: 'globalKey' }).state).toBe('missing');
  });
  it('shows a value a script set on a collection for this session', () => {
    writeSessionCollection('col1', 'set', 'colKey', 'scripted');
    expect(readWatched({ scope: 'collection', key: 'colKey', collectionId: 'col1' })).toMatchObject({ value: 'scripted', script: true });
    writeSessionCollection('col1', 'unset', 'colKey');
    expect(readWatched({ scope: 'collection', key: 'colKey', collectionId: 'col1' })).toMatchObject({ value: 'colVal', script: false });
  });
});
