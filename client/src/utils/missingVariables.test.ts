import { describe, it, expect } from 'vitest';
import { usedVariableNames, renameVariable, findMissingVariables, makeShareLookup, substituteVars, splitVarChips, emptyHostVariable, isPrivateTarget, buildShareSend, neededShareVariables } from './missingVariables';

describe('findMissingVariables', () => {
  it('reports only names with no record; empty values and disabled records count as defined', () => {
    const out = findMissingVariables(
      [{ label: 'Login', fields: { url: '{{base}}/x/{{empty}}', headers: [{ key: 'A', value: '{{tok}}', enabled: true }, { key: 'B', value: '{{off}}', enabled: false }], body: '{"a":"{{$guid}} {{ col }}"}' } }],
      ['empty', 'col'],
    );
    expect(out.map((m) => m.name).sort()).toEqual(['base', 'tok']);
    expect(out.find((m) => m.name === 'tok')!.usedIn).toEqual(['Login › Headers']);
  });

  it('skips names a script assigns', () => {
    const out = findMissingVariables(
      [{ label: 'R', fields: { preRequestScript: "pm.environment.set('token', 'x')", url: '{{token}}' } }],
      [],
    );
    expect(out).toEqual([]);
  });
});

describe('variable names a request uses (FILE-VARS: Used by, rename)', () => {
  const req = {
    url: 'https://{{host}}/x?f={{ doc }}', params: [{ key: 'a', value: '{{p}}' }], headers: [{ key: 'X', value: '{{temp.h}} {{$guid}}' }],
    body: { mode: 'form-data', raw: '<a>{{doc}}</a>', formData: [{ key: 'f', value: '', type: 'file', var: 'contract' }, { key: 't', value: 'contract', type: 'text' }], binary: { var: 'temp.big' } },
  };
  it('finds {{name}} in the URL, params, headers and body text (trimmed), and the variables of file rows and the binary body', () => {
    expect([...usedVariableNames(req)].sort()).toEqual(['contract', 'doc', 'host', 'p', 'temp.big', 'temp.h']);
    expect([...usedVariableNames(null)]).toEqual([]);
    expect(usedVariableNames({ body: { formData: [{ type: 'text', var: 'x' }] } }).has('x')).toBe(false);
  });
  it('renames a variable in text and in file rows, and leaves the rest alone', () => {
    expect(renameVariable(req, 'nope', 'x')).toBeNull();
    const doc = renameVariable(req, 'doc', 'invoice')!;
    expect(doc.url).toBe('https://{{host}}/x?f={{invoice}}');
    expect((doc.body as any).raw).toBe('<a>{{invoice}}</a>');
    expect(doc.headers).toBeUndefined();
    const big = renameVariable(req, 'temp.big', 'scan')!;
    expect(big).toEqual({ body: { ...req.body, binary: { var: 'scan' } } });
    // A text value that only looks like the name is not a reference.
    expect((renameVariable(req, 'contract', 'c2')!.body as any).formData).toEqual([{ key: 'f', value: '', type: 'file', var: 'c2' }, { key: 't', value: 'contract', type: 'text' }]);
  });
});

describe('public share helpers', () => {
  const link = [{ key: 'baseUrl', value: 'https://qa.example.test' }, { key: 'phone', value: null }, { key: 'token', value: 'LINKTOKEN' }];

  it('resolves session value first, then the link value, and leaves unknown names as written', () => {
    const lookup = makeShareLookup({ phone: '555', token: 'MINE' }, link);
    expect(substituteVars('{{baseUrl}}/u?p={{phone}}&t={{token}}&x={{nope}}', lookup)).toBe('https://qa.example.test/u?p=555&t=MINE&x={{nope}}');
    // An empty session value does not hide the link value.
    expect(makeShareLookup({ token: '' }, link)('token')).toBe('LINKTOKEN');
    expect(substituteVars('{{$timestamp}}', lookup)).toMatch(/^\d+$/);
  });

  it('splits a URL into text and variable chips', () => {
    expect(splitVarChips('{{baseUrl}}/a/{{id}}')).toEqual([
      { type: 'var', value: 'baseUrl' }, { type: 'text', value: '/a/' }, { type: 'var', value: 'id' },
    ]);
  });

  it('blocks only an empty variable in the host, never one in the path', () => {
    const lookup = makeShareLookup({}, link);
    expect(emptyHostVariable('https://{{host}}.example.com/x', lookup)).toBe('host');
    expect(emptyHostVariable('{{baseUrl}}/x/{{id}}', lookup)).toBeNull();
    expect(emptyHostVariable('{{phone}}/x', lookup)).toBe('phone');
    expect(emptyHostVariable('https://api.test/{{id}}', lookup)).toBeNull();
  });

  it('flags private and localhost targets', () => {
    for (const u of ['http://localhost:3000/x', '127.0.0.1/a', 'http://10.1.2.3', 'https://192.168.1.5/x', 'http://172.20.0.1', 'http://[::1]/', 'http://169.254.169.254/latest', 'http://box.local/']) expect(isPrivateTarget(u), u).toBe(true);
    for (const u of ['https://api.example.com', 'http://172.32.0.1', 'http://8.8.8.8']) expect(isPrivateTarget(u), u).toBe(false);
  });

  it('turns the safe view into a send: placeholder auth and headers resolved, body built', () => {
    const lookup = makeShareLookup({ token: 'MINE' }, link);
    const out = buildShareSend({
      method: 'POST', url: '{{baseUrl}}/login',
      headers: [{ key: 'X-Trace', value: 't1', enabled: true }],
      auth: { type: 'bearer', bearer: { token: '{{token}}' } },
      body: { mode: 'raw', rawLanguage: 'json', raw: '{"p":"{{phone}}"}' },
    }, lookup);
    expect(out.url).toBe('https://qa.example.test/login');
    expect(out.headers).toMatchObject({ 'X-Trace': 't1', Authorization: 'Bearer MINE', 'Content-Type': 'application/json' });
    expect(out.body).toBe('{"p":"{{phone}}"}');
    expect(neededShareVariables(['baseUrl', 'phone', 'token', '$guid'], lookup)).toEqual(['phone']);
  });

  it('sends the raw body with the Content-Type the main app would: JSON is the default language', () => {
    const lookup = makeShareLookup({}, link);
    const ct = (body: any, headers: any[] = []) => buildShareSend({ method: 'POST', url: 'https://x.test', headers, body }, lookup).headers['Content-Type'];
    expect(ct({ mode: 'raw', raw: '{}' })).toBe('application/json');
    expect(ct({ mode: 'raw', rawLanguage: 'xml', raw: '<a/>' })).toBe('application/xml');
    expect(ct({ mode: 'raw', rawLanguage: 'text', raw: 'x' })).toBe('text/plain');
    expect(ct({ mode: 'raw', raw: '{}' }, [{ key: 'content-type', value: 'application/vnd.api+json', enabled: true }])).toBeUndefined();
  });

  it('[NESTED-VARS] fills a link value that holds another placeholder', () => {
    const lookup = makeShareLookup({}, [{ key: 'u', value: 'https://{{gw}}/e' }, { key: 'gw', value: 'g.test' }]);
    expect(substituteVars('{{u}}', lookup)).toBe('https://g.test/e');
  });
});

describe('[NESTED-VARS] findMissingVariables follows defined values', () => {
  it("reports a name used only inside another variable's value, through every level, without looping", () => {
    const values: Record<string, string> = { Urlpop: 'https://{{gateway}}/endpoint', a: '{{b}}', b: '{{a}} {{c}}' };
    const out = findMissingVariables(
      [{ label: 'R', fields: { url: '{{Urlpop}}', headers: [{ key: 'A', value: '{{a}}', enabled: true }] } }],
      ['Urlpop', 'a', 'b'],
      (n) => values[n],
    );
    expect(out.map((m) => m.name).sort()).toEqual(['c', 'gateway']);
    expect(out.find((m) => m.name === 'gateway')!.usedIn).toEqual(['R › URL (via Urlpop)']);
  });
});
