import { planRequest, runGuarded, compileFind, insertedVariables, operationFits, cacheFindReplace, takeFindReplace, FindReplaceError, MAX_MATCHES, type Op, type PlanRequest, type Target, type PlanContext } from '../utils/findReplace';

const req = (over: Partial<PlanRequest> = {}): PlanRequest => ({
  method: 'GET', url: 'https://api.old.com/users', params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' }, settings: {},
  preRequestScript: '', testScript: '', ...over,
});
const text = (find: string, replace: string, over: Partial<Extract<Op, { kind: 'text' }>> = {}): Op => ({ kind: 'text', find, replace, matchCase: false, wholeWord: false, regex: false, ...over });
const plan = (r: PlanRequest, target: Target, op: Op, select?: (id: string) => boolean) => {
  const run: PlanContext['run'] = { matches: 0, zeroLength: false };
  return { ...planRequest(r, { target, op, run, select }), run };
};
const row = (key: string, value: string, enabled = true) => ({ key, value, enabled });

describe('text search', () => {
  it('replaces in the URL and keeps disabled params when the query changes', () => {
    const r = req({ url: 'https://api.old.com/u?env=old&x=1', params: [row('dbg', 'old', false), row('env', 'old'), row('x', '1')] });
    const p = plan(r, 'url', text('old', 'new'));
    expect(p.count).toBe(2);
    expect(p.patch!.url).toBe('https://api.new.com/u?env=new&x=1');
    expect(p.patch!.params).toEqual([row('dbg', 'old', false), row('env', 'new'), row('x', '1')]);
    expect(p.matches[0]).toMatchObject({ field: 'url', before: 'old', after: 'new', prefix: 'https://api.' });
  });

  it('syncs path variables, keeping the values of names that stay', () => {
    const r = req({ url: 'https://h/a/:id/b/:old', settings: { timeout: 5, pathVariables: [{ key: 'id', value: '7' }, { key: 'old', value: '9' }] } });
    expect(plan(r, 'url', text(':old', ':fresh')).patch!.settings).toEqual({ timeout: 5, pathVariables: [{ key: 'id', value: '7' }, { key: 'fresh', value: '' }] });
    expect(plan(r, 'url', text('https', 'http')).patch!.settings).toBeUndefined();
  });

  it('Match case, Whole word, Regex with $1, and a replacement that contains the find text', () => {
    const r = req({ testScript: 'Token token tokens' });
    expect(plan(r, 'testScript', text('token', 'x')).count).toBe(3);
    expect(plan(r, 'testScript', text('token', 'x', { matchCase: true })).count).toBe(2);
    expect(plan(r, 'testScript', text('token', 'x', { wholeWord: true })).patch!.testScript).toBe('x x tokens');
    expect(plan(r, 'testScript', text('(tok)en', '$1-$&-$$', { regex: true, matchCase: true })).patch!.testScript).toBe('Token tok-token-$ tok-token-$s');
    expect(plan(req({ testScript: 'aa' }), 'testScript', text('a', 'aa')).patch!.testScript).toBe('aaaa');
    // Literal mode: no pattern syntax and no $ expansion.
    expect(plan(req({ testScript: 'a.b axb' }), 'testScript', text('a.b', '$&')).patch!.testScript).toBe('$& axb');
  });

  it('does not count or replace empty matches, and rejects a bad pattern', () => {
    const p = plan(req({ testScript: 'bbb' }), 'testScript', text('a*', 'z', { regex: true }));
    expect([p.count, p.patch, p.run.zeroLength]).toEqual([0, null, true]);
    expect(() => compileFind(text('(', '', { regex: true }) as any)).toThrow(FindReplaceError);
  });

  it('stops a catastrophic regex', () => {
    const op = text('(a+)+$', '', { regex: true });
    expect(() => runGuarded(op, () => plan(req({ testScript: `${'a'.repeat(40)}!` }), 'testScript', op), 200)).toThrow('Pattern took too long');
  });

  it('applies only the selected matches', () => {
    const r = req({ testScript: 'a a a' });
    const all = plan(r, 'testScript', text('a', 'b')).matches;
    expect(plan(r, 'testScript', text('a', 'b'), (id) => id === all[1].matchId).patch!.testScript).toBe('a b a');
  });

  it('Query searches params (disabled too) and rebuilds the URL from the enabled ones', () => {
    const r = req({ url: 'https://h/p?a=old#frag', params: [row('a', 'old'), row('b', 'old', false)] });
    const p = plan(r, 'query', text('old', '{{v}}'));
    expect(p.matches.map((m) => [m.field, m.disabled])).toEqual([['params.value', undefined], ['params.value', true]]);
    expect(p.patch!.url).toBe('https://h/p?a={{v}}#frag');
  });

  it('All counts a query value once and searches headers, auth, body and scripts', () => {
    const r = req({
      url: 'https://h/zz?q=zz', params: [row('q', 'zz')], headers: [row('X-A', 'zz')], auth: { type: 'bearer', bearer: { token: 'zz' } },
      body: { mode: 'raw', raw: 'zz' }, preRequestScript: 'zz', testScript: 'zz',
    });
    const p = plan(r, 'all', text('zz', 'yy'));
    expect(p.matches.map((m) => m.field)).toEqual(['url', 'params.value', 'headers.value', 'auth.bearer.token', 'body.raw', 'preRequestScript', 'testScript']);
    expect(p.patch!.url).toBe('https://h/yy?q=yy');
  });

  it('Body: graphql and text form rows, never file rows or inactive modes', () => {
    const g = req({ body: { mode: 'graphql', graphql: { query: 'q old', variables: 'old' }, raw: 'old' } });
    expect(plan(g, 'body', text('old', 'new')).patch!.body).toEqual({ mode: 'graphql', graphql: { query: 'q new', variables: 'new' }, raw: 'old' });
    const f = req({ body: { mode: 'form-data', formData: [{ ...row('k', 'old'), type: 'file' }, row('old', 'v', false)] } });
    expect(plan(f, 'body', text('old', 'new')).matches.map((m) => m.field)).toEqual(['body.formData.key']);
  });

  it('masks secret auth values but shows variables', () => {
    const secret = plan(req({ auth: { type: 'basic', basic: { username: 'bob-s3cr', password: 'hunter-s3cr' } } }), 'auth', text('s3cr', 'zz'));
    const password = secret.matches.find((m) => m.field === 'auth.basic.password')!;
    expect(password).toMatchObject({ secret: true, before: '••••••', after: '••••••' });
    expect(password.prefix).toBeUndefined();
    expect(JSON.stringify(secret.matches)).not.toContain('hunter');
    expect(secret.patch!.auth.basic.password).toBe('hunter-zz');
    expect(plan(req({ auth: { type: 'bearer', bearer: { token: '{{tok}}' } } }), 'auth', text('tok', 't2')).matches[0].secret).toBeUndefined();
  });

  it('warns when raw JSON stops parsing', () => {
    const r = req({ body: { mode: 'raw', raw: '{"a":1}', rawLanguage: 'json' } });
    expect(plan(r, 'body', text('}', '')).invalidJson).toBe(true);
    expect(plan(r, 'body', text('1', '2')).invalidJson).toBe(false);
  });

  it('stops scanning once the match cap is passed, across the requests of one run', () => {
    const run: PlanContext['run'] = { matches: 0, zeroLength: false };
    const op = text('a', 'b');
    const r = req({ testScript: 'a'.repeat(MAX_MATCHES + 5) });
    const first = planRequest(r, { target: 'testScript', op, run });
    expect([first.count, first.matches.length]).toEqual([MAX_MATCHES + 1, MAX_MATCHES]);
    expect(planRequest(r, { target: 'testScript', op, run }).count).toBe(0);
  });

  it('gives a literal search the same time budget as a regex', () => {
    const slow = () => { const end = Date.now() + 500; while (Date.now() < end) { /* busy */ } };
    expect(() => runGuarded(text('a', 'b'), slow, 50)).toThrow('Pattern took too long');
    expect(() => runGuarded({ kind: 'clearScript' }, slow, 50)).toThrow('Narrow the search');
  });

  it('has one size budget per run, not per field', () => {
    const run: PlanContext['run'] = { matches: 0, zeroLength: false };
    const ctx = { target: 'testScript' as Target, op: text('a', 'x'.repeat(10_000)), run };
    const r = req({ testScript: 'a'.repeat(6000) }); // about 60 MB once replaced
    expect(() => planRequest(r, ctx)).not.toThrow();
    expect(() => planRequest(r, ctx)).toThrow('Narrow the search');
  });
});

describe('URL query is rewritten per segment', () => {
  const url = 'https://h/p?q=hello+world&flag&{{qs}}&&x=a%2fb&n=1#f';
  const params = [row('q', 'hello+world'), row('flag', ''), row('{{qs}}', ''), row('x', 'a/b'), row('n', '1')];

  it('keeps every segment that did not change byte for byte', () => {
    const r = req({ url, params });
    expect(plan(r, 'query', { kind: 'addOrSet', key: 'n', value: '2', mode: 'orCreate' }).patch!.url).toBe(url.replace('n=1', 'n=2'));
    expect(plan(r, 'query', { kind: 'addOrSet', key: 'new', value: 'v w', mode: 'orCreate' }).patch!.url).toBe(url.replace('#f', '&new=v%20w#f'));
    expect(plan(r, 'query', { kind: 'removeKey', key: 'x' }).patch!.url).toBe(url.replace('&x=a%2fb', ''));
    expect(plan(r, 'query', text('flag', 'on')).patch!.url).toBe(url.replace('&flag&', '&on&'));
    expect(plan(r, 'query', text('hello', 'bye')).patch!.url).toBe(url.replace('hello+', 'bye+'));
    expect(plan(r, 'all', text('1', '3')).patch!.url).toBe(url.replace('n=1', 'n=3'));
  });
});

describe('bulk edit', () => {
  const addOrSet = (key: string, value: string, mode: 'orCreate' | 'existingOnly' = 'orCreate'): Op => ({ kind: 'addOrSet', key, value, mode });

  it('Query Add or set: every occurrence, disabled stays disabled, URL shows enabled rows only', () => {
    const r = req({ url: 'https://h/p?v=1', params: [row('v', '1'), row('v', '2', false)] });
    const p = plan(r, 'query', addOrSet('v', '3'));
    expect(p.patch!.params).toEqual([row('v', '3'), row('v', '3', false)]);
    expect(p.patch!.url).toBe('https://h/p?v=3');
    // A key is case-sensitive; a missing one is added enabled, or skipped with Replace existing only.
    expect(plan(r, 'query', addOrSet('V', 'x')).patch!.url).toBe('https://h/p?v=1&V=x');
    expect(plan(r, 'query', addOrSet('V', 'x', 'existingOnly'))).toMatchObject({ patch: null, unchangedReason: 'No matching query parameter' });
    expect(plan(r, 'query', addOrSet('new', 'a b')).patch!.url).toBe('https://h/p?v=1&new=a%20b');
  });

  it('Query operations keep a query that only the URL holds, and Reset keeps the hash', () => {
    const r = req({ url: 'https://h/p?keep=1#top' });
    expect(plan(r, 'query', addOrSet('t', '{{tok}}')).patch!.url).toBe('https://h/p?keep=1&t={{tok}}#top');
    const reset = plan(r, 'query', { kind: 'reset' });
    expect(reset.patch).toEqual({ url: 'https://h/p#top', params: [] });
    expect(reset.destructive.paramsDeleted).toBe(1);
    expect(plan(req(), 'query', { kind: 'reset' })).toMatchObject({ patch: null, unchangedReason: 'Nothing to reset' });
    const removed = plan(req({ url: 'https://h?a=1&b=2', params: [row('a', '1'), row('b', '2'), row('a', '9', false)] }), 'query', { kind: 'removeKey', key: 'a' });
    expect(removed.patch).toEqual({ url: 'https://h?b=2', params: [row('b', '2')] });
    expect(removed.destructive.paramsDeleted).toBe(2);
  });

  it('Headers: names ignore case, Remove and Reset', () => {
    const r = req({ headers: [row('x-env', 'a'), row('X-Env', 'b', false), row('Other', 'o')] });
    expect(plan(r, 'headers', addOrSet('X-ENV', 'z')).patch!.headers).toEqual([row('x-env', 'z'), row('X-Env', 'z', false), row('Other', 'o')]);
    expect(plan(req({ headers: [row('x-env', 'z')] }), 'headers', addOrSet('x-env', 'z'))).toMatchObject({ patch: null, unchangedReason: 'Already has this value' });
    expect(plan(r, 'headers', { kind: 'removeKey', key: 'x-ENV' }).patch!.headers).toEqual([row('Other', 'o')]);
    const reset = plan(r, 'headers', { kind: 'reset' });
    expect(reset.patch!.headers).toEqual([]);
    expect(reset.destructive.headersDeleted).toBe(3);
  });

  it('Reset keeps the SOAP headers of a WSDL request unless asked to remove them', () => {
    const r = req({ method: 'POST', settings: { schema: { id: 's', operation: 'o' } }, headers: [row('Content-Type', 'text/xml'), row('SOAPAction', '"a"'), row('X', '1')] });
    expect(plan(r, 'headers', { kind: 'reset' }).patch!.headers).toEqual([row('Content-Type', 'text/xml'), row('SOAPAction', '"a"')]);
    expect(plan(r, 'headers', { kind: 'reset', removeSoapHeaders: true }).patch!.headers).toEqual([]);
  });

  it('Headers apply to the connections that send header rows: SSE and WS with custom headers', () => {
    const op = addOrSet('X', '1');
    expect(plan(req({ method: 'SSE' }), 'headers', op).count).toBe(1);
    expect(plan(req({ method: 'WS', settings: { connection: { wsAuthType: 'headers' } } }), 'headers', op).count).toBe(1);
    expect(plan(req({ method: 'WS' }), 'headers', op).unchangedReason).toMatch(/WebSocket does not send/);
    expect(plan(req({ method: 'SOCKETIO' }), 'headers', op).unchangedReason).toMatch(/Socket\.IO/);
    expect(plan(req({ method: 'KAFKA' }), 'headers', op).unchangedReason).toBe('Kafka headers are set in the connection settings');
  });

  it('Set auth with the filter, including "Has own credentials"', () => {
    const op: Op = { kind: 'setAuth', auth: { type: 'basic', basic: { username: '{{u}}', password: '{{p}}' } }, onlyIfType: ['hasCredentials'] };
    expect(plan(req({ auth: { type: 'bearer', bearer: { token: 't' } } }), 'auth', op).patch!.auth).toEqual({ type: 'basic', bearer: { token: 't' }, basic: { username: '{{u}}', password: '{{p}}' } });
    for (const type of ['none', 'inherit']) expect(plan(req({ auth: { type } }), 'auth', op).unchangedReason).toBe('Auth type does not match the filter');
    expect(plan(req({ auth: { type: 'basic', basic: { password: '{{p}}', username: '{{u}}' } } }), 'auth', op).unchangedReason).toBe('Already has this value');
    expect(plan(req({ method: 'WS' }), 'auth', op).unchangedReason).toBe('Connection request');
    const none = plan(req({ auth: { type: 'bearer', bearer: { token: 'sup3r' } } }), 'auth', { kind: 'setAuth', auth: { type: 'none' } });
    expect(none.destructive.authRemoved).toBe(1);
    expect(JSON.stringify(none.matches)).not.toContain('sup3r');
  });

  it('Set auth keeps the other stored auth blocks', () => {
    const auth = { type: 'oauth2', oauth2: { token: 't', clientId: 'c' }, basic: { username: 'u', password: 'p' } };
    const bearer = plan(req({ auth }), 'auth', { kind: 'setAuth', auth: { type: 'bearer', bearer: { token: '{{t}}' } } });
    expect(bearer.patch!.auth).toEqual({ ...auth, type: 'bearer', bearer: { token: '{{t}}' } });
    expect(plan(req({ auth }), 'auth', { kind: 'setAuth', auth: { type: 'inherit' } }).patch!.auth).toEqual({ ...auth, type: 'inherit' });
  });

  it('Body fields: form-data and urlencoded only, file rows untouched', () => {
    const f = req({ body: { mode: 'form-data', formData: [{ ...row('up', ''), type: 'file' }, row('a', '1', false)] } });
    expect(plan(f, 'body', addOrSet('a', '2')).patch!.body.formData[1]).toEqual(row('a', '2', false));
    expect(plan(f, 'body', addOrSet('up', 'x'))).toMatchObject({ patch: null, unchangedReason: 'File field' });
    expect(plan(f, 'body', { kind: 'removeKey', key: 'up' })).toMatchObject({ patch: null, unchangedReason: 'File field' });
    expect(plan(f, 'body', addOrSet('n', '1')).patch!.body.formData[2]).toMatchObject({ key: 'n', type: 'text', enabled: true });
    const u = req({ body: { mode: 'urlencoded', urlencoded: [row('a', '1')] } });
    expect(plan(u, 'body', { kind: 'removeKey', key: 'a' }).patch!.body).toEqual({ mode: 'urlencoded', urlencoded: [] });
    expect(plan(req({ body: { mode: 'raw', raw: 'a=1' } }), 'body', addOrSet('a', '2')).unchangedReason).toBe('Body is not form-data / urlencoded');
  });

  it('Scripts: Clear, and Add snippet at the three positions', () => {
    const r = req({ testScript: 'old();' });
    const add = (position: 'start' | 'end' | 'replace') => plan(r, 'testScript', { kind: 'addSnippet', code: 'new();', position }).patch!.testScript;
    expect([add('start'), add('end'), add('replace')]).toEqual(['new();\n\nold();', 'old();\n\nnew();', 'new();']);
    expect(plan(req(), 'testScript', { kind: 'addSnippet', code: 'new();', position: 'start' }).patch!.testScript).toBe('new();');
    expect(plan(r, 'testScript', { kind: 'addSnippet', code: 'new();', position: 'replace' }).destructive.scriptsReplaced).toBe(1);
    const cleared = plan(r, 'testScript', { kind: 'clearScript' });
    expect([cleared.patch!.testScript, cleared.destructive.scriptsCleared]).toEqual(['', 1]);
    expect(plan(req(), 'testScript', { kind: 'clearScript' }).unchangedReason).toBe('Script is already empty');
  });

  it('knows which operations fit a target and which variables an operation inserts', () => {
    expect(operationFits('url', addOrSet('a', 'b'))).toBe(false);
    expect(operationFits('all', { kind: 'reset' })).toBe(false);
    expect(operationFits('body', { kind: 'reset' })).toBe(false);
    expect(insertedVariables(addOrSet('k', '{{a}} {{ b }} {{$guid}}'))).toEqual(['a', 'b']);
  });

  it('a cached preview is single use and bound to its user', () => {
    const entry = cacheFindReplace({ userId: 'u', collectionId: 'c', folderId: null, target: 'url', op: text('a', 'b'), versions: new Map() });
    expect(takeFindReplace(entry.id, 'c', 'other')).toBeNull();
    expect(takeFindReplace(entry.id, 'c', 'u')).toBeTruthy();
    expect(takeFindReplace(entry.id, 'c', 'u')).toBeNull();
  });
});
