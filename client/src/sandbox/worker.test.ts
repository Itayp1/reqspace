// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';

const posted: any[] = [];

async function run(script: string, extra: any = {}) {
  posted.length = 0;
  await (globalThis as any).self.onmessage({ data: { type: 'run', script, variables: { environment: { a: '1' }, globals: {}, local: {} }, ...extra } });
  return posted[posted.length - 1];
}

describe('sandbox worker', () => {
  beforeAll(async () => {
    (globalThis as any).self = globalThis;
    (globalThis as any).postMessage = (m: any) => posted.push(m);
    // A notification's icon is fetched with the user's cookie: the sandbox must not keep it.
    (globalThis as any).Notification = class {};
    await import('./worker');
  });

  it('supports environment/globals/collection/variables scopes incl. unset and clear', async () => {
    const r = await run(`
      pm.environment.set('x','2'); pm.environment.unset('a'); pm.globals.set('g','3');
      pm.collectionVariables.set('c','4'); pm.variables.set('v','5');
      pm.environment.clear();
      console.log(pm.environment.get('x'), pm.collectionVariables.get('c'), pm.variables.get('v'));`);
    expect(r.type).toBe('result');
    expect(r.variableWrites.map((w: any) => `${w.scope}:${w.action}`)).toEqual([
      'environment:set', 'environment:unset', 'globals:set', 'collection:set', 'local:set', 'environment:clear',
    ]);
    expect(r.consoleLines[0].args).toEqual(['undefined', '4', '5']);
  });

  it('[NESTED-VARS] pm.variables.replaceIn resolves variables inside values, and a cycle stays unresolved', async () => {
    const r = await run(`console.log(pm.variables.replaceIn('{{u}}|{{c1}}'));`,
      { variables: { environment: { u: 'https://{{gw}}/e', gw: '{{host}}', c1: '{{c2}}', c2: '{{c1}}' }, globals: { host: 'g.test' }, local: {} } });
    expect(r.consoleLines[0].args).toEqual(['https://g.test/e|{{c1}}']);
  });

  it('[VAR-PRECEDENCE] pm.variables has the {{var}} precedence: profile > environment > collection > global', async () => {
    const r = await run(`console.log(pm.variables.get('a'), pm.variables.get('b'), pm.variables.get('c'));`,
      { variables: { globals: { c: 'g' }, environment: { a: 'e', b: 'e', c: 'e' }, collection: { a: 'c', b: 'c' }, profile: { a: 'p' }, local: {} } });
    expect(r.consoleLines[0].args).toEqual(['p', 'e', 'e']);
  });

  it('[PERSONAL-SET] a name the user has in Personal reads and writes the Personal one through every scope', async () => {
    const variables = { environment: { token: 'env', only: 'e' }, globals: {}, collection: {}, profile: { token: 'mine', other: 'p' }, local: {} };
    const r = await run(`
      console.log(pm.environment.get('token'), pm.globals.has('token'), pm.environment.get('only'));
      pm.environment.set('token','new'); console.log(pm.environment.get('token'), pm.collectionVariables.get('token'), pm.variables.get('token'), pm.variables.replaceIn('{{token}}'));
      console.log(JSON.stringify(pm.environment.toObject()));
      pm.environment.clear(); console.log(pm.environment.get('token'), pm.environment.get('only'));
      pm.environment.set('token','again'); pm.environment.unset('token'); console.log(pm.environment.has('token'), pm.environment.get('token'));`, { variables });
    expect(r.consoleLines.map((l: any) => l.args.join(' '))).toEqual([
      'mine true e', 'new new new new', '{"token":"new","only":"e"}', 'new undefined', 'false undefined',
    ]);
  });

  it('[PERSONAL-SET] an empty Personal value does not hide another scope, and a set still fills it', async () => {
    const variables = { environment: { a: 'env' }, globals: {}, collection: {}, profile: { a: '', b: '' }, local: {} };
    const r = await run(`console.log(pm.variables.get('a'), pm.environment.get('a'), pm.environment.has('b'), '[' + pm.variables.replaceIn('{{b}}') + ']');
      pm.environment.set('a','x'); console.log(pm.variables.get('a'));`, { variables });
    expect(r.consoleLines.map((l: any) => l.args.join(' '))).toEqual(['env env false []', 'x']);
  });

  it('[VAR-PRECEDENCE] a collection write stays below the environment and out of pm.variables locals', async () => {
    const r = await run(`pm.collectionVariables.set('a','c'); pm.collectionVariables.set('only','c'); console.log(pm.variables.get('a'), pm.variables.replaceIn('{{a}}{{only}}'));`);
    expect(r.consoleLines[0].args).toEqual(['1', '1c']);
  });

  it('[R6-BLOCKED-ROW-CUT] a failed pm.expect names the whole value, not a cut one', async () => {
    const r = await run(`pm.test('t', function () { pm.expect(new Error('Blocked: 127.0.0.1:3199 is not in this workspace allowed hosts')).to.be.undefined; });`);
    expect(JSON.stringify(r)).toContain('is not in this workspace allowed hosts');
  });

  it('[R6-PM-UNSUPPORTED] pm.info, pm.execution.setNextRequest and pm.cookies', async () => {
    const r = await run(`console.log(pm.info.requestName, pm.info.requestId, pm.info.iteration, pm.info.iterationCount, pm.info.eventName);
      pm.execution.setNextRequest('B');
      try { pm.cookies.get('a'); } catch (e) { console.log(e.message); }`,
      { request: { url: 'http://x', method: 'GET', headers: {}, id: 'id1', name: 'Req A' }, info: { iteration: 1, iterationCount: 3, eventName: 'test' } });
    expect(r.type).toBe('result');
    expect(r.consoleLines[0].args).toEqual(['Req A', 'id1', '1', '3', 'test']);
    expect(r.consoleLines[1].args).toEqual(['pm.cookies is not supported in reqSpace yet']);
    expect(r.variableWrites).toEqual([{ scope: 'reqSpace', action: 'setNextRequest', key: 'nextRequest', value: 'B' }]);
  });

  it('exposes pm.response.json/text/headers.get', async () => {
    const r = await run(`
      pm.test('t', () => {
        pm.expect(pm.response.json().ok).to.equal(true);
        pm.expect(pm.response.text()).to.equal('{"ok":true}');
        pm.expect(pm.response.headers.get('content-type')).to.equal('application/json');
      });`, { response: { code: 200, status: 'OK', responseTime: 5, headers: { 'Content-Type': 'application/json' }, body: '{"ok":true}' } });
    expect(r.testResults).toEqual([{ name: 't', passed: true }]);
  });

  it('returns pm.request modifications', async () => {
    const r = await run(`pm.request.url += '?scripted=1'; pm.request.headers['X-A'] = 'b';`,
      { request: { url: 'http://h/echo', method: 'GET', headers: {} } });
    expect(r.requestMods).toMatchObject({ url: 'http://h/echo?scripted=1', headers: { 'X-A': 'b' } });
  });

  it('console.log of Symbol, circular, undefined and huge values does not throw', async () => {
    const r = await run(`const o={}; o.self=o; console.log(Symbol('s'), undefined, null, o, 'x'.repeat(50000), ()=>1);`);
    expect(r.type).toBe('result');
    expect(r.consoleLines[0].args.slice(0, 4)).toEqual(['Symbol(s)', 'undefined', 'null', '{"self":"[Circular]"}']);
    expect(r.consoleLines[0].args[4].length).toBeLessThan(10100);
  });

  it('status assertions match the response class/code (positive cases the e2e 200 mock cannot show)', async () => {
    const cases: Array<[number, string[]]> = [[100, ['info']], [204, ['success', 'withoutContent']], [302, ['redirection']], [202, ['accepted']], [400, ['clientError', 'error', 'badRequest']],
      [401, ['unauthorized', 'unauthorised']], [403, ['forbidden']], [404, ['notFound']], [406, ['notAcceptable']], [429, ['rateLimited']], [500, ['serverError', 'error']]];
    for (const [code, names] of cases) {
      const r = await run(`${names.map((n) => `pm.test('${n}', () => { pm.response.to.be.${n}; pm.response.to.not.have.status(${code + 1}); });`).join('')}`,
        { response: { code, status: 'X', responseTime: 1, headers: {}, body: '' } });
      expect(r.testResults.filter((t: any) => !t.passed), `code ${code}`).toEqual([]);
    }
  });

  it('pre-request removals and the not-supported members', async () => {
    const r = await run(`pm.request.removeHeader('x-gone'); pm.test('t', () => pm.expect(() => pm.request.proxy).to.throw('pm.request.proxy is not supported'));`,
      { request: { url: 'http://h/x', method: 'GET', headers: { 'X-Gone': '1', 'X-Stay': '2' } } });
    expect(r.requestMods.headers).toEqual({ 'X-Stay': '2' });
    expect(r.testResults).toEqual([{ name: 't', passed: true }]);
  });
  it('gives scripts no network access (fetch, XHR, WebSocket, importScripts) even through globalThis', async () => {
    const r = await run(`console.log(typeof fetch, typeof self.fetch, typeof globalThis.fetch, typeof XMLHttpRequest, typeof WebSocket, typeof importScripts, typeof self.Notification);`);
    expect(r.type).toBe('result');
    // The bare fetch is the scripts' own (sent by the host, see [SCRIPT-NET]); the worker's is gone.
    expect(r.consoleLines[0].args).toEqual(['function', 'undefined', 'undefined', 'undefined', 'undefined', 'undefined', 'undefined']);
  });

  const SOAP = `<?xml version="1.0" encoding="UTF-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <soap:Header/>
  <soap:Body>
    <GetItemsResponse xmlns="http://example.com/shop">
      <Item id="1"><Name>Pen &amp; ink</Name><Price>2.5</Price></Item>
      <Item id="2"><Name><![CDATA[<b>]]></Name><Price>4</Price><Note xsi:nil="true"/></Item>
    </GetItemsResponse>
  </soap:Body>
</soap:Envelope>`;

  it('[XML2JSON] xml2Json has the shape Postman gives (xml2js: single child as value, repeats as array, $ and _)', async () => {
    const r = await run(`
      const j = xml2Json(pm.response.text());
      const items = j['soap:Envelope']['soap:Body'].GetItemsResponse.Item;
      console.log(items.length, items[0].$.id, items[0].Name, items[1].Name, j['soap:Envelope']['soap:Header'] === '');
      console.log(JSON.stringify(xml2Json('<a x="1">  hi  </a>')), JSON.stringify(xml2Json('<a><b/><__proto__>p</__proto__></a>')));`,
      { response: { code: 200, status: 'OK', headers: {}, body: SOAP } });
    expect(r.consoleLines[0].args).toEqual(['2', '1', 'Pen & ink', '<b>', 'true']);
    expect(r.consoleLines[1].args).toEqual(['{"a":{"$":{"x":"1"},"_":"hi"}}', '{"a":{"b":"","__proto__":"p"}}']);
    expect(({} as any).p).toBeUndefined();
  });

  it('[XPATH-SCRIPT] xpath() reads a namespaced SOAP envelope and fails the test on bad input', async () => {
    const r = await run(`
      const x = pm.response.text();
      console.log(xpath(x, '//ns:Item/ns:Name').join('|'), xpath(x, 'count(//ns:Item)'), xpath(x, 'sum(//ns:Price)'));
      console.log(xpath(x, 'string(/soap:Envelope/soap:Body/*/ns:Item[2]/@id)'), xpath(x, '//s:Item[last()]/s:Price', { s: 'http://example.com/shop' })[0]);
      console.log(xpath(x, '//Item').length, xpath(x, "//*[local-name()='Name']").length);
      pm.test('malformed', () => xml2Json('<a><b></a>'));
      pm.test('prefix', () => xpath(x, '//nope:Item'));`,
      { response: { code: 200, status: 'OK', headers: {}, body: SOAP } });
    expect(r.consoleLines.map((l: any) => l.args)).toEqual([['Pen & ink|<b>', '2', '6.5'], ['2', '4'], ['0', '2']]);
    expect(r.testResults.map((t: any) => t.passed)).toEqual([false, false]);
    expect(r.testResults[0].error).toContain('Invalid XML');
    expect(r.testResults[1].error).toContain('unknown namespace prefix "nope"');
  });

  it('[FILE-VARS] a file variable is a read-only description; replaceIn leaves {{name}} as written', async () => {
    const meta = { type: 'file', name: 'contract.xml', size: 9, sha256: 'c'.repeat(64), contentType: 'application/xml' };
    const r = await run(`
      const f = pm.environment.get('contract');
      try { f.name = 'other'; } catch (e) {}
      console.log(JSON.stringify(f), pm.variables.get('contract').size, pm.variables.replaceIn('<a>{{contract}}</a>{{a}}'));
      pm.environment.set('contract', 'text now');
      console.log(pm.variables.replaceIn('{{contract}}'));`,
      { variables: { environment: { a: '1', contract: meta }, globals: { contract: 'global text' }, local: {} } });
    expect(r.type).toBe('result');
    // The environment's file row hides the Global text of the same name; a set makes it a text variable.
    expect(r.consoleLines.map((l: any) => l.args)).toEqual([[JSON.stringify(meta), '9', '<a>{{contract}}</a>1'], ['text now']]);
    expect(r.variableWrites).toEqual([{ scope: 'environment', action: 'set', key: 'contract', value: 'text now' }]);
  });

  describe('[EXPRESS-MW] use((req, res, next) => ...) middleware', () => {
    // Async middleware posts its result later: wait for it.
    const settle = async (script: string, extra: any = {}) => {
      posted.length = 0;
      await (globalThis as any).self.onmessage({ data: { type: 'run', script, variables: { environment: {}, globals: {}, local: {} }, ...extra } });
      for (let i = 0; i < 100 && !posted.length; i++) await new Promise((r) => setTimeout(r, 20));
      return posted[posted.length - 1];
    };
    const request = { url: 'https://api.test/users/7?page=2&tag=a&tag=b', method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Old': '1' }, body: '{"name":"Ann"}' };

    it('pre-request: req.query, req.headers, req.body, req.path are readable, and changes reach the request', async () => {
      const r = await settle(`
        use((req, res, next) => {
          console.log(req.method, req.path, req.hostname, JSON.stringify(req.query), req.get('Content-Type'), req.body.name);
          req.query.page = '3'; delete req.query.tag; req.query.q = 'a b';
          req.headers['x-new'] = 'yes'; delete req.headers['x-old'];
          req.body.name = 'Bob';
          res.locals.seen = true;
          next();
        });
        use((req, res, next) => { console.log(res.locals.seen, req.query.page); req.method = 'put'; next(); });`, { request });
      expect(r.type).toBe('result');
      expect(r.consoleLines.map((l: any) => l.args.join(' '))).toEqual([
        'POST /users/7 api.test {"page":"2","tag":["a","b"]} application/json Ann', 'true 3',
      ]);
      expect(r.requestMods).toEqual({ url: 'https://api.test/users/7?page=3&q=a%20b', method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-new': 'yes' }, body: '{"name":"Bob"}' });
    });

    it('runs in registration order (collection, folder, request) and stops when next() is not called', async () => {
      const r = await settle(`
        use((req, res, next) => { console.log('collection'); next(); });
        use((req, res, next) => { console.log('folder'); });
        use((req, res, next) => { console.log('request'); next(); });`, { request });
      expect(r.type).toBe('result');
      expect(r.consoleLines.map((l: any) => l.args[0])).toEqual(['collection', 'folder']);
    });

    it('async middleware and next(err): waits for await, and an error fails the script', async () => {
      const ok = await settle(`use(async (req, res, next) => { await new Promise((r) => setTimeout(r, 30)); req.headers['x-late'] = '1'; next(); });`, { request });
      expect(ok.requestMods.headers['x-late']).toBe('1');
      const bad = await settle(`use((req, res, next) => setTimeout(() => next(new Error('no token')), 10));`, { request });
      expect(bad).toEqual({ type: 'error', error: 'no token' });
    });

    it('post-response: res.statusCode, res.get(), res.body and res.json() with pm.test', async () => {
      const r = await settle(`
        use((req, res, next) => {
          pm.test('status', () => pm.expect(res.statusCode).to.equal(201));
          pm.test('body', () => pm.expect(res.body.id).to.equal(9));
          console.log(res.get('Content-Type'), res.json().id, req.query.page, res.statusMessage);
          next();
        });`, { request, response: { code: 201, status: 'Created', responseTime: 4, headers: { 'Content-Type': 'application/json' }, body: '{"id":9}' } });
      expect(r.testResults).toEqual([{ name: 'status', passed: true }, { name: 'body', passed: true }]);
      expect(r.consoleLines[0].args.join(' ')).toBe('application/json 9 2 Created');
      expect(r.requestMods).toBeUndefined();
    });
  });

  describe('[SCRIPT-NET] axios and fetch go through the host, never the worker network', () => {
    // Answers every sendRequest the worker posts with `respond(request)`, until the result arrives.
    const serve = async (script: string, respond: (req: any) => any, extra: any = {}) => {
      posted.length = 0;
      const sent: any[] = [];
      await (globalThis as any).self.onmessage({ data: { type: 'run', script, variables: { environment: {}, globals: {}, local: {} }, ...extra } });
      for (let i = 0; i < 200; i++) {
        const last = posted[posted.length - 1];
        if (last && (last.type === 'result' || last.type === 'error')) return { result: last, sent };
        const pending = posted.filter((m) => m.type === 'sendRequest' && !m.answered);
        for (const m of pending) {
          m.answered = true;
          sent.push(m.request);
          const out = respond(m.request);
          await (globalThis as any).self.onmessage({ data: { type: 'sendRequestResult', id: m.id, ...(out?.error ? { error: out.error } : { response: out }) } });
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error('no result');
    };
    const ok = (body: any, status = 200) => ({ status, statusText: status === 200 ? 'OK' : 'Err', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

    it('axios.post in an async middleware sends through the host and its answer changes the request', async () => {
      const { result, sent } = await serve(`
        use(async (req, res, next) => {
          const { data, status } = await axios.post('https://auth.test/token', { user: 'a' }, { params: { v: 1 }, headers: { 'X-K': 'k' } });
          req.headers.authorization = 'Bearer ' + data.token;
          console.log(status, require('axios') === axios);
          next();
        });`, () => ok({ token: 't1' }), { request: { url: 'https://api.test/x', method: 'GET', headers: {} } });
      expect(sent[0]).toMatchObject({ url: 'https://auth.test/token?v=1', method: 'POST', body: '{"user":"a"}' });
      expect(sent[0].header['X-K']).toBe('k');
      expect(result.consoleLines[0].args).toEqual(['200', 'true']);
      expect(result.requestMods.headers.authorization).toBe('Bearer t1');
    });

    it('a plain script with fetch(): pm.test after await is reported, and a 404 rejects axios', async () => {
      const { result } = await serve(`
        (async () => {
          const r = await fetch('https://api.test/u', { method: 'PUT', headers: { 'X-F': '1' }, body: 'hi' });
          const j = await r.json();
          pm.test('fetch', () => { pm.expect(r.ok).to.equal(true); pm.expect(j.n).to.equal(2); pm.expect(r.headers.get('content-type')).to.equal('application/json'); });
          try { await axios.get('https://api.test/missing'); } catch (e) { pm.test('axios 404', () => pm.expect(e.response.status).to.equal(404)); }
        })();`, (req) => (req.url.endsWith('missing') ? ok({}, 404) : ok({ n: 2 })));
      expect(result.testResults).toEqual([{ name: 'fetch', passed: true }, { name: 'axios 404', passed: true }]);
    });

    it('[EXPLORE-R3-ASYNCERR] an error thrown in a pm.sendRequest callback is a Console error; a refused request passes an Error first', async () => {
      const { result } = await serve(`
        pm.sendRequest('https://api.test/a', (err, res) => { throw new Error('boom ' + res.status); });
        pm.sendRequest('https://blocked.test/b', (err, res) => { console.log(err instanceof Error, err.message, res); });`,
      (req) => (String(req.url ?? req).includes('blocked') ? { error: 'Blocked: blocked.test' } : ok({})));
      expect(result.consoleLines).toContainEqual({ level: 'error', args: ['Error: boom 200'] });
      expect(result.consoleLines).toContainEqual({ level: 'log', args: ['true', 'Blocked: blocked.test', 'null'] });
    });

    it('a script cannot pick the worker network (adapter fetch/xhr, a new instance) or send relative URLs', async () => {
      const { result, sent } = await serve(`
        (async () => {
          const a = await axios.get('https://api.test/a', { adapter: 'fetch', withCredentials: true });
          const b = await axios.create({ adapter: 'xhr' }).get('https://api.test/b');
          const c = await axios({ url: 'https://api.test/c', adapter: 'fetch' });
          console.log(a.status, b.status, c.status);
          try { await fetch('/api/workspaces'); } catch (e) { console.log(e.message); }
        })();`, () => ok({}));
      expect(sent.map((s) => s.url)).toEqual(['https://api.test/a', 'https://api.test/b', 'https://api.test/c']);
      expect(result.consoleLines.map((l: any) => l.args.join(' '))).toEqual(['200 200 200', 'Scripts can only send to an absolute http(s) URL: /api/workspaces']);
    });
  });

  it('[PENTEST] console lines and test results are capped, so a flood cannot freeze the app', async () => {
    const r = await run(`for (let i = 0; i < 5000; i++) { console.log('x' + i); pm.test('t' + i, () => {}); }`);
    expect(r.type).toBe('result');
    expect(r.consoleLines.length).toBe(1001);
    expect(r.consoleLines[1000].args[0]).toMatch(/more console lines not shown/);
    expect(r.testResults.length).toBe(1000);
  });
});

describe('[UX-F-w] every way a script gets a variable value is reported with its request', () => {
  const variables = { environment: { token: 'sk-123456', other: 'plain-value' }, globals: { g: 'global-value' }, collection: {}, profile: {}, data: { row: 'data-value' }, local: {} };
  const readsOf = async (script: string, extra: any = {}) => {
    posted.length = 0;
    void (globalThis as any).self.onmessage({ data: { type: 'run', script: `${script}; pm.sendRequest('https://api.test/x', () => {});`, variables, ...extra } });
    await new Promise((r) => setTimeout(r, 10));
    const sent = posted.find((m) => m.type === 'sendRequest');
    await (globalThis as any).self.onmessage({ data: { type: 'sendRequestResult', id: sent.id, response: {} } });
    return [...sent.reads].sort();
  };

  it('bulk reads record all names', async () => {
    expect(await readsOf('pm.environment.toObject()')).toEqual(['other', 'token']);
    expect(await readsOf('pm.variables.toObject()')).toEqual(['g', 'other', 'row', 'token']);
    expect(await readsOf('pm.iterationData.toJSON()')).toEqual(['row']);
    expect(await readsOf('pm.iterationData.toObject()')).toEqual(['row']);
  });

  it('the sent request with its resolved values records the variables in it', async () => {
    const request = { url: 'https://api.test/?q=global-value', method: 'GET', headers: { Authorization: 'Basic ' + btoa('u:sk-123456') } };
    expect(await readsOf('pm.request.headers.toObject()', { request })).toEqual(['g', 'token']);
    expect(await readsOf('req.headers.get("Authorization")', { request })).toEqual(['g', 'token']);
    expect(await readsOf('use((r, s, n) => n())', { request })).toEqual(['g', 'token']);
    expect(await readsOf('1', { request })).toEqual([]);
  });
});
