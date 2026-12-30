// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
// @ts-ignore -- jsdom ships no types; only its DOMParser is used here
import { JSDOM } from 'jsdom';
import { parseXmlDocument } from '../utils/xmlPath';
import { addToScript, jsonTests, statusTests, structureTest, wholeChoice, xmlSpotAt, xmlTests, xmlValueOf } from '../utils/testFromResponse';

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

// "Create a test from the response": every block the menu generates, run by the app's own sandbox.
describe('[TEST-FROM-RESPONSE] generated tests in the sandbox', () => {
  const answer = (body: string, code = 200, type = 'application/json') => ({ response: { code, status: 'X', responseTime: 1, headers: { 'Content-Type': type }, body } });
  const results = async (script: string, body: string, code?: number, type?: string) => (await run(script, answer(body, code, type))).testResults as { name: string; passed: boolean; error?: string }[];
  const problems = (error = '') => error.replace(/^expected data to satisfy schema but found following errors:\n/, '').split('\n');

  /** The structure test of `body`: passes on it, and on `changed` fails with exactly `lines`. */
  const structure = async (body: unknown, changed: unknown, lines: string[]) => {
    const made = structureTest(body);
    expect(await results(made.code, JSON.stringify(body))).toEqual([{ name: made.name, passed: true }]);
    const [failed] = await results(made.code, JSON.stringify(changed));
    expect(problems(failed.error)).toEqual(lines);
    return made;
  };

  const customers = [{ id: 1, zip: '3303', 'e-mail': null, tags: [] }, { id: 2, zip: 90210, 'e-mail': null, tags: ['vip'], nick: 'N' }];

  it('the schema of the spec: merged list items, mixed types, null only, optional fields, never the values', async () => {
    const made = structureTest(customers);
    expect(made.schema).toEqual({ type: 'array', items: { type: 'object', required: ['id', 'zip', 'e-mail', 'tags'], properties: { id: { type: 'number' }, zip: { type: ['string', 'number'] }, 'e-mail': {}, tags: { type: 'array', items: { type: 'string' } }, nick: { type: 'string' } } } });
    expect(made.code).toContain('"zip": { "type": ["string", "number"] },');
    expect(made.code).not.toContain('3303');
    // Other values, more fields and an empty list are still the same structure.
    expect(await results(made.code, JSON.stringify([{ id: 9.5, zip: 1, 'e-mail': 'x@y', tags: ['a', 'b'], extra: {} }]))).toEqual([{ name: 'Response structure', passed: true }]);
    expect(await results(made.code, '[]')).toEqual([{ name: 'Response structure', passed: true }]);
    await structure(customers, [{ id: '1', zip: true, tags: [1], nick: null }], [
      "[0] must have required property 'e-mail'", '[0].id must be number', '[0].zip must be string or number', '[0].tags[0] must be string', '[0].nick must be string',
    ]);
    await structure(customers, { id: 1 }, ['the whole response must be array']);
  });

  it('object stays object, list stays list, number stays number, at every level', async () => {
    const order = { data: { status: 'NEW', total: 129.9, paid: false, coupon: null, items: [{ sku: 'A', qty: 2 }, { sku: 'B', qty: 1 }], 'ship-to': { city: 'x', note: '' } } };
    await structure(order, { data: { total: '1', paid: 0, coupon: 'c', items: [{ sku: 'A', qty: 2 }, { sku: 'B', qty: '1' }], 'ship-to': [] } }, [
      "data must have required property 'status'", 'data.total must be number', 'data.paid must be boolean', 'data.items[1].qty must be number', 'data["ship-to"] must be object',
    ]);
    await structure(order, { data: null }, ['data must be object']);
    await structure(order, {}, ["the whole response must have required property 'data'"]);
    await structure({ a: { b: [] } }, { a: { b: {} } }, ['a.b must be array']);
    await structure([[1], [2, 3]], [[1], ['x']], ['[1][0] must be number']);
    await structure([1, null], ['1'], ['[0] must be number or null']);
    await structure([{ a: 1 }, null], [{ a: 'x' }], ['[0].a must be number']);
    await structure({ n: null }, {}, ["the whole response must have required property 'n'"]);
    await structure('text', 1, ['the whole response must be string']);
    await structure(5, '5', ['the whole response must be number']);
    await structure(true, 'true', ['the whole response must be boolean']);
  });

  it('a root that is null or empty checks what is known', async () => {
    for (const [body, schema] of [[null, {}], [[], { type: 'array' }], [{}, { type: 'object' }]] as const) {
      const made = structureTest(body);
      expect(made.schema).toEqual(schema);
      expect((await results(made.code, JSON.stringify(body)))[0].passed).toBe(true);
    }
  });

  it('keys with dashes, dots, quotes, slashes, Hebrew and schema words', async () => {
    const body = { 'a.b': 1, 'say "hi"': 'x', 'x/y~z': [1], 'שם': 'דנה', 'with space': { $ref: 'r', $id: 'i', required: [1], properties: 2, type: 'x', enum: null, $schema: 's' } };
    const changed = { 'a.b': '1', 'say "hi"': 2, 'x/y~z': ['1'], 'שם': 3, 'with space': { $ref: 1, $id: 'i', required: {}, properties: 2, type: 'x', enum: null, $schema: 's' } };
    await structure(body, changed, ['["a.b"] must be number', '["say \\"hi\\""] must be string', '["x/y~z"][0] must be number', '["שם"] must be string', '["with space"].$ref must be string', '["with space"].required must be array']);
  });

  it('__proto__ is left out, and names every object has are kept only when every item has them', () => {
    const made = structureTest(JSON.parse('[{"__proto__":1,"constructor":"c","toString":"t"},{"constructor":"d"}]'));
    expect(made.schema.items).toEqual({ type: 'object', properties: { constructor: { type: 'string' } }, required: ['constructor'] });
  });

  it('the first 10 problems, then how many more', async () => {
    const [failed] = await results(structureTest([1]).code, JSON.stringify(Array.from({ length: 500 }, () => 'x')));
    expect(problems(failed.error)).toEqual([...Array.from({ length: 10 }, (_, i) => `[${i}] must be number`), 'and 490 more']);
  });

  it('a long or deep response is cut a level at a time, and the name says so', async () => {
    const ids = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`id${i}`, { n: i }]));
    const made = structureTest({ byId: ids });
    expect(made.name).toBe('Response structure (first 2 levels)');
    expect(made.schema).toEqual({ type: 'object', required: ['byId'], properties: { byId: { type: 'object' } } });
    expect(made.code.length).toBeLessThan(50_000);
    expect((await results(made.code, JSON.stringify({ byId: {} })))[0].passed).toBe(true);
    let deep: any = 1;
    for (let i = 0; i < 40; i++) deep = [deep];
    const cutDown = structureTest(deep);
    expect(cutDown.name).toBe('Response structure (first 20 levels)');
    expect((await results(cutDown.code, JSON.stringify(deep)))[0].passed).toBe(true);
  });

  it('a list of 20000 items is one schema', () => {
    expect(structureTest(Array.from({ length: 20000 }, (_, id) => ({ id }))).code.length).toBeLessThan(400);
  });

  it('every row of the choices table passes on its value and fails on a changed one', async () => {
    const body = { data: { s: 'NEW', empty: '', n: 129.9, b: false, z: null, list: [1, 2], none: [], obj: {}, 'ship-to': { 'שם "x"': 'y' } } };
    const changed = { data: { s: 1, empty: null, n: '129.9', b: 'false', z: 0, list: [], none: {}, obj: null, 'ship-to': {} } };
    const rows: [(string | number)[], string[], Record<string, boolean>][] = [
      // The path, the ids offered, and which of them still pass on the changed response.
      [['data', 's'], ['exists', 'equals', 'type'], { exists: true }],
      [['data', 'empty'], ['exists', 'equals', 'type'], {}],
      [['data', 'n'], ['exists', 'equals', 'type'], { exists: true }],
      [['data', 'b'], ['exists', 'equals', 'type'], { exists: true }],
      [['data', 'z'], ['null'], {}],
      [['data', 'list'], ['exists', 'length', 'notempty'], { exists: true }],
      [['data', 'none'], ['exists', 'length'], { exists: true }],
      [['data', 'obj'], ['exists'], {}],
      [['data', 'ship-to', 'שם "x"'], ['exists', 'equals', 'type'], {}],
    ];
    for (const [path, ids, stillPass] of rows) {
      const tests = jsonTests(path, path.reduce<any>((v, k) => v[k], body));
      expect(tests.map((t) => t.id), path.join('.')).toEqual(ids);
      for (const t of tests) {
        expect(await results(t.code, JSON.stringify(body)), t.name).toEqual([{ name: t.name, passed: true }]);
        const [again] = await results(t.code, JSON.stringify(changed));
        expect([again.name, again.passed]).toEqual([t.name, !!stillPass[t.id]]);
        // A missing parent is a failed assertion, not a script error.
        expect((await results(t.code, '{}'))[0]).toMatchObject({ name: t.name, passed: false });
      }
    }
    expect(jsonTests(['data', 'items', 0, 'sku'], 'A-100')[1].code).toBe('pm.test("data.items[0].sku equals \\"A-100\\"", function () {\n    pm.expect(pm.response.json()?.data?.items?.[0]?.sku).to.eql("A-100");\n});');
    expect(jsonTests([], [1])[0].name).toBe('response exists');
    expect(jsonTests(['t'], 'x'.repeat(201)).map((t) => t.id)).toEqual(['exists', 'type']);
    expect(jsonTests(['t'], 'x'.repeat(100))[1].code).toContain('x'.repeat(100));
    expect(jsonTests(['t'], 'x'.repeat(100))[1].label).toContain('…');
  });

  it('the status tests', async () => {
    const [ok, any2xx] = statusTests(200);
    expect(await results(`${ok.code}\n${any2xx.code}`, '{}', 200)).toEqual([{ name: 'Status code is 200', passed: true }, { name: 'Status code is 2xx', passed: true }]);
    expect((await results(`${ok.code}\n${any2xx.code}`, '{}', 404)).map((r) => r.passed)).toEqual([false, false]);
    expect(statusTests(404).map((t) => t.id)).toEqual(['status']);
  });

  it('the XML tests, with a default namespace, repeated elements and attributes', async () => {
    (globalThis as any).DOMParser ??= new JSDOM('').window.DOMParser;
    const soap = (status: string, total: string) => `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><GetOrderResponse xmlns="http://acme.test/orders"><Order id="7"><Status>${status}</Status><Total>${total}</Total><Item><Sku>A</Sku></Item><Item><Sku>B</Sku></Item></Order></GetOrderResponse></soap:Body></soap:Envelope>`;
    const good = soap('NEW', '129.90');
    const parsed = parseXmlDocument(good)!;
    const offered = (needle: string, attr?: string) => xmlTests(xmlValueOf(parsed.doc, parsed.namespaces, xmlSpotAt(good, good.indexOf(needle) + 1)!.index, attr)!);
    const status = offered('<Status');
    expect(status.map((t) => t.name)).toEqual(['GetOrderResponse/Order/Status exists', 'GetOrderResponse/Order/Status equals "NEW"']);
    expect(status[1].code).toContain('pm.expect(xpath(pm.response.text(), "/soap:Envelope/soap:Body/ns:GetOrderResponse/ns:Order/ns:Status")[0]).to.eql("NEW");');
    const second = offered('<Sku>B');
    expect(second[1].code).toContain('ns:Item[2]/ns:Sku');
    const all = [...status, ...offered('<Total'), ...second, ...offered('<Order', 'id'), ...offered('<Order'), ...offered('<soap:Body')];
    const script = all.map((t) => t.code).join('\n\n');
    expect((await results(script, good, 200, 'text/xml')).filter((r) => !r.passed)).toEqual([]);
    const failed = (await results(script, soap('OLD', 'n/a').replace('id="7"', 'id="8"').replace('<Sku>B', '<Sku>C'), 200, 'text/xml')).filter((r) => !r.passed).map((r) => r.name);
    expect(failed).toEqual(['GetOrderResponse/Order/Status equals "NEW"', 'GetOrderResponse/Order/Total equals "129.90"', 'GetOrderResponse/Order/Total is a number', 'GetOrderResponse/Order/Item[2]/Sku equals "B"', 'GetOrderResponse/Order/@id equals "7"']);
  });

  it('jsonSchema with a script\'s own schema, options, negation or plain value works as before', async () => {
    const r = await run(`
      pm.test('own', () => pm.response.to.have.jsonSchema({ type: 'object', properties: { a: { type: 'number' } } }));
      pm.test('negated passes', () => pm.response.to.not.have.jsonSchema({ type: 'array' }));
      pm.test('negated on a match', () => pm.response.to.not.have.jsonSchema({ type: 'object' }));
      pm.test('one error', () => pm.response.to.have.jsonSchema({ type: 'object', required: ['x', 'y'] }, { allErrors: false }));
      pm.test('no messages', () => pm.response.to.have.jsonSchema({ type: 'object', required: ['x'] }, { messages: false }));
      pm.test('draft-04', () => pm.response.to.have.jsonSchema({ $schema: 'http://json-schema.org/draft-04/schema#', properties: { a: { type: 'number', maximum: 1, exclusiveMaximum: true } } }));
      pm.test('a value', () => pm.expect({ items: [{ q: 'x' }] }).to.have.jsonSchema({ properties: { items: { items: { properties: { q: { type: 'number' } } } } } }));
      pm.test('a value at the root', () => pm.expect('x').to.have.jsonSchema({ type: 'number' }));
    `, answer('{"a":1}'));
    expect(r.testResults.map((t: any) => [t.name, t.passed])).toEqual([['own', true], ['negated passes', true], ['negated on a match', false], ['one error', false], ['no messages', false], ['draft-04', false], ['a value', false], ['a value at the root', false]]);
    expect(r.testResults[2].error).toContain('expected data to not satisfy schema');
    expect(problems(r.testResults[3].error)).toEqual(["the whole response must have required property 'x'"]);
    expect(problems(r.testResults[4].error)).toEqual(['the whole response fails "required"']);
    expect(problems(r.testResults[5].error)).toEqual(['a must be < 1']);
    expect(problems(r.testResults[6].error)).toEqual(['items[0].q must be number']);
    expect(problems(r.testResults[7].error)).toEqual(['data must be number']);
  });

  const script0 = '// mine\npm.test("customer", function () {\n    pm.expect(1).to.eql(1);\n});';

  it('the whole response: two tests, then "already there", replace with its status test, and a hand-edited block', async () => {
    const first = wholeChoice(script0, { a: 1 }, 200, 'OK');
    expect([first.label, first.name, first.two]).toEqual(['Test the status and structure', 'Status code is 200 and Response structure', true]);
    const added = addToScript(script0, first.code);
    expect(added).toBe(`${script0}\n\n${first.code}\n`);
    expect((await results(added, '{"a":2}')).map((r) => [r.name, r.passed])).toEqual([['customer', true], ['Status code is 200', true], ['Response structure', true]]);
    // Same structure (another order of keys would do too): greyed out. Windows line endings as well.
    for (const s of [added, added.replace(/\n/g, '\r\n')]) expect(wholeChoice(s, { a: 5 }, 200, 'OK')).toMatchObject({ have: true, sub: 'The structure is already in Tests.' });

    const after = `${added}\n// after\n`;
    const other = wholeChoice(after, { error: 'no' }, 404, 'Not Found');
    expect(other).toMatchObject({ label: 'Replace the structure test', two: true, sub: 'The structure of this response (404 Not Found) is different from the one in Tests.' });
    const replaced = addToScript(after, other.code, other.old);
    expect(replaced).toBe(`${script0}\n\n${other.code}\n\n// after\n`);
    expect(replaced).toContain('Status code is 404');

    // No status test right above it: only the structure changes places.
    const apart = `${first.code.split('\n\n')[0]}\n\n// x\n\n${first.code.split('\n\n')[1]}`;
    const only = wholeChoice(apart, { b: 1 }, 200, 'OK');
    expect(only.two).toBeFalsy();
    expect(addToScript(apart, only.code, only.old)).toContain('// x\n\npm.test("Response structure"');
    // The status test is already there: only the structure is added.
    expect(wholeChoice(statusTests(200)[0].code, { b: 1 }, 200, 'OK').code.startsWith('pm.test("Response structure"')).toBe(true);
    // Changed by hand into code: not touched, a new one is added.
    const edited = added.replace('"type": "object"', 'type: kind');
    const next = wholeChoice(edited, { b: 1 }, 200, 'OK');
    expect([next.label, next.old]).toEqual(['Test the status and structure', undefined]);
  });

  it('adding never changes what is in the script', () => {
    const t = 'pm.test("t", f);';
    expect(addToScript('', t)).toBe(`${t}\n`);
    expect(addToScript('a();', t)).toBe(`a();\n\n${t}\n`);
    expect(addToScript('a();\n', t)).toBe(`a();\n\n${t}\n`);
    expect(addToScript('a();\n\n', t)).toBe(`a();\n\n${t}\n`);
    expect(addToScript('a();  ', t)).toBe(`a();  \n\n${t}\n`);
    expect(addToScript('a();\r\nb();', 'x {\n}')).toBe('a();\r\nb();\r\n\r\nx {\r\n}\r\n');
    expect(addToScript('OLD $& tail', 'new $&', 'OLD')).toBe('new $& $& tail');
  });
});
