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

  it('[VAR-PRECEDENCE] a collection write stays below the environment and out of pm.variables locals', async () => {
    const r = await run(`pm.collectionVariables.set('a','c'); pm.collectionVariables.set('only','c'); console.log(pm.variables.get('a'), pm.variables.replaceIn('{{a}}{{only}}'));`);
    expect(r.consoleLines[0].args).toEqual(['1', '1c']);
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
    const r = await run(`console.log(typeof fetch, typeof self.fetch, typeof globalThis.fetch, typeof XMLHttpRequest, typeof WebSocket, typeof importScripts);`);
    expect(r.type).toBe('result');
    expect(r.consoleLines[0].args).toEqual(['undefined', 'undefined', 'undefined', 'undefined', 'undefined', 'undefined']);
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
});
