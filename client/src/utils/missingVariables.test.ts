import { describe, it, expect, vi } from 'vitest';
import { usedVariableNames, renameVariable, findMissingVariables, makeShareLookup, substituteVars, splitVarChips, emptyHostVariable, isPrivateTarget, privateTargetKind, privateTargetNotice, hostPort, buildShareSend, neededShareVariables, originOf, leadingVariable, hostVariableOf, onAddress, serverCoverage, withHostVariable, pickedServer, needsLiveConfirm, valuesToCreate, withBlanks, missingScopes, defaultMissingScope, missingUsedIn, allValuesTyped } from './missingVariables';
import { summarizeView, diffSharedViews, changeCounts, planCopyUpdate, copyFields, rememberShareAccess, shareAccessToken } from './shareDrafts';
import { useCollectionStore } from '../store/collectionStore';
const useCollectionStoreCols = (collections: any[]) => useCollectionStore.setState({ collections });
import { useEnvironmentStore } from '../store/environmentStore';
import { useRequestStore } from '../store/requestStore';
import { useAuthStore } from '../store/authStore';
import { useToastStore } from '../store/toastStore';
import { closeTabsOfGoneEnvironments, collectionsWithoutAttachRight, attachedEnvironments, collectionsOfEnvironment, missingIn, namesOr, scriptSetNames } from './collectionEnvironments';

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

  it('[R4-EMPTY-SECRET] the dialog creates only the names given a value: an empty one stays missing and is asked again', () => {
    const rows = { baseUrl: { value: 'https://api.test' }, apiKey: { value: '' } };
    expect(valuesToCreate(rows).map(([k]) => k)).toEqual(['baseUrl']);
    const next = findMissingVariables([{ label: 'R', fields: { url: '{{baseUrl}}/x', headers: [{ key: 'X-Api-Key', value: '{{apiKey}}' }] } }], valuesToCreate(rows).map(([k]) => k));
    expect(next.map((m) => m.name)).toEqual(['apiKey']);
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

  it('[SHARE-LOCAL-NOTE] splits private targets into loopback and private network', () => {
    for (const u of ['http://localhost:3000/x', 'http://app.localhost', '127.0.0.1/a', 'http://[::1]/']) expect(privateTargetKind(u), u).toBe('loopback');
    for (const u of ['http://10.1.2.3', 'https://192.168.1.5/x', 'http://172.20.0.1', 'http://169.254.169.254/latest', 'http://box.local/', 'http://[fd00::1]/']) expect(privateTargetKind(u), u).toBe('private');
    expect(privateTargetKind('https://api.example.com')).toBeNull();
    expect(hostPort('http://localhost:3000/orders/7')).toBe('localhost:3000');
    expect(hostPort('192.168.1.5/x')).toBe('192.168.1.5');
  });

  it('[SHARE-LOCAL-NOTE] privateTargetNotice: not for the page own host, and on a private page only for loopback', () => {
    // A public page: every private target is worth a note.
    expect(privateTargetNotice('http://localhost:3000/x', 'reqspace.example.com')).toBe('loopback');
    expect(privateTargetNotice('http://10.0.0.5/x', 'reqspace.example.com')).toBe('private');
    expect(privateTargetNotice('https://api.example.com/x', 'reqspace.example.com')).toBeNull();
    // The target is the host serving the page (an instance calling its own API).
    expect(privateTargetNotice('http://10.0.0.5:8080/x', '10.0.0.5')).toBeNull();
    expect(privateTargetNotice('http://localhost:3000/x', 'localhost')).toBeNull();
    // The page is on a private network: another private host is the same network, loopback is still the visitor's computer.
    expect(privateTargetNotice('http://10.0.0.9/x', '10.0.0.5')).toBeNull();
    expect(privateTargetNotice('http://box.local/x', 'intranet.local')).toBeNull();
    expect(privateTargetNotice('http://127.0.0.1:9/x', 'localhost')).toBe('loopback');
    expect(privateTargetNotice('http://localhost:3000/x', '10.0.0.5')).toBe('loopback');
    // No page host (desktop app): the plain rule.
    expect(privateTargetNotice('http://10.0.0.9/x', '')).toBe('private');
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

  it('EXPLORE-R2-RUN: a value a script stored as a number (pm.environment.set("petId", json.id)) is not a crash', () => {
    const values: Record<string, unknown> = { petId: 7, ok: true };
    const run = () => findMissingVariables(
      [{ label: 'R', fields: { url: 'https://x.test/pets/{{petId}}?ok={{ok}}' } }],
      ['petId', 'ok'],
      (n) => values[n] as string | undefined,
    );
    expect(run).not.toThrow();
    expect(run()).toEqual([]);
  });
});

describe('[SHARE-LIVE] diffSharedViews: what the sharer changed, per request key', () => {
  const req = (key: string, name: string, extra: Record<string, unknown> = {}) => ({ key, name, method: 'GET', url: 'https://api.test/' + key, headers: [], params: [], body: { mode: 'none' }, auth: { type: 'none' }, folder: null, order: 0, ...extra });
  const view = (requests: any[], name = 'Orders API') => ({ collection: { name, description: '' }, requests });
  const before = summarizeView(view([req('a', 'Get order'), req('b', 'Create order'), req('c', 'Delete order'), req('d', 'List orders')]));

  it('same view: nothing changed', () => {
    expect(diffSharedViews(before, before)).toEqual({ changes: [], collection: false });
  });

  it('lists added, renamed, changed (with the parts) and removed requests, and counts them', () => {
    const after = summarizeView(view([
      req('a', 'Get one order'),
      req('b', 'Create order', { method: 'POST', headers: [{ key: 'X-Trace', value: '1', enabled: true }], body: { mode: 'raw', raw: '{}' } }),
      req('d', 'List orders'),
      req('e', 'Refund order'),
    ]));
    const { changes, collection } = diffSharedViews(before, after);
    expect(collection).toBe(false);
    expect(changes).toEqual([
      { kind: 'added', key: 'e', name: 'Refund order' },
      { kind: 'renamed', key: 'a', name: 'Get one order', from: 'Get order' },
      { kind: 'changed', key: 'b', name: 'Create order', parts: ['URL', 'headers', 'body'] },
      { kind: 'removed', key: 'c', name: 'Delete order' },
    ]);
    expect(changeCounts(changes)).toBe('1 request added, 1 renamed, 1 changed, 1 removed.');
    expect(changeCounts(changes.filter(c => c.kind === 'added').concat({ kind: 'added', key: 'f', name: 'x' }))).toBe('2 requests added.');
    expect(changeCounts([])).toBe('');
  });

  it('a renamed collection or a moved request is not a request change; a hidden value is not in the view at all', () => {
    const after = summarizeView(view([req('a', 'Get order', { order: 3 }), req('b', 'Create order'), req('c', 'Delete order'), req('d', 'List orders')], 'Orders API v2'));
    expect(diffSharedViews(before, after)).toEqual({ changes: [], collection: true });
  });

  it('the summary survives localStorage (the "seen" baseline after a reload)', () => {
    const after = summarizeView(view([req('a', 'Get order', { auth: { type: 'bearer', bearer: { token: '{{token}}' } } })]));
    const { changes } = diffSharedViews(JSON.parse(JSON.stringify(before)), after);
    expect(changes.find(c => c.key === 'a')).toEqual({ kind: 'changed', key: 'a', name: 'Get order', parts: ['auth'] });
    expect(changes.filter(c => c.kind === 'removed').map(c => c.key)).toEqual(['b', 'c', 'd']);
  });
});

describe('[R4-GETUPDATES-WHERE] the access code entered on the share page serves the synced copy in any tab', () => {
  it('a token the page stored is read by another tab (localStorage), this tab first', () => {
    sessionStorage.clear(); localStorage.clear();
    rememberShareAccess('lnk1', 'tok-A');
    sessionStorage.clear(); // another tab of the same browser
    expect(shareAccessToken('lnk1')).toBe('tok-A');
    sessionStorage.setItem('reqspace.share.lnk1.token', 'tok-tab');
    expect(shareAccessToken('lnk1')).toBe('tok-tab');
    expect(shareAccessToken('other')).toBeNull();
  });
});

describe('[SHARE-COPY] planCopyUpdate: what Get updates does to a copy that follows a link', () => {
  const shared = (key: string, name: string, url: string) => ({ key, name, method: 'GET', url, headers: [], params: [], body: { mode: 'none' }, auth: { type: 'none' } });
  const row = (r: any, mine: Partial<any> = {}) => ({ _id: 'id-' + r.key, ...copyFields(r), ...mine });

  it('nothing changed upstream: nothing to do, even for requests the visitor edited', () => {
    const a = shared('a', 'A', 'https://x/a');
    expect(planCopyUpdate([row(a, { url: 'https://mine' })], ['a'], { requests: [a] }).changes).toEqual([]);
  });

  it('a change upstream updates an unchanged request, and an edited one keeps its own edits, and says so', () => {
    const a = shared('a', 'A', 'https://x/a'), b = shared('b', 'B', 'https://x/b');
    const plan = planCopyUpdate([row(a), row(b, { name: 'My B' })], ['a', 'b'], { requests: [shared('a', 'A', 'https://x/a2'), shared('b', 'B', 'https://x/b2')] });
    expect(plan.update.map(u => u.row._id)).toEqual(['id-a', 'id-b']);
    expect(plan.update[1].fields).toMatchObject({ name: 'My B', url: 'https://x/b2' });
    expect(plan.kept).toEqual(['My B']);
    expect(changeCounts(plan.changes)).toBe('2 requests changed.');
  });

  it("[R4-GETUPDATES-MERGE] an edited request is merged part by part: the source's changes come in, the visitor's other edits stay, and a clash goes to the source and is named", () => {
    const a = { ...shared('a', 'A', 'https://x/a'), headers: [{ key: 'X-Src', value: '1', enabled: true }] };
    const b = shared('b', 'B', 'https://x/b');
    const myHeaders = [{ key: 'X-Mine', value: 'v', enabled: true }];
    const rows = [row(a, { headers: myHeaders }), row(b, { url: 'https://mine/b' })];
    const next = [{ ...a, url: 'https://x/a2' }, { ...shared('b', 'B', 'https://x/b2') }];
    const plan = planCopyUpdate(rows, ['a', 'b'], { requests: next });
    const ua = plan.update.find(u => u.row._id === 'id-a')!;
    expect(ua.fields.url).toBe('https://x/a2'); // only the source changed it
    expect(ua.fields.headers).toEqual(myHeaders); // only the visitor changed them
    const ub = plan.update.find(u => u.row._id === 'id-b')!;
    expect(ub.fields.url).toBe('https://x/b2'); // both changed it: the source wins
    expect(plan.kept).toEqual(['A']);
    expect(plan.conflicts).toEqual(['B']);
    expect(plan.keep).toEqual([]);
  });

  it('new upstream is added unless the visitor deleted it; removed upstream is deleted when unchanged', () => {
    const a = shared('a', 'A', 'https://x/a');
    const plan = planCopyUpdate([row(a)], ['a', 'gone'], { requests: [shared('gone', 'G', 'u'), shared('n', 'N', 'u')] });
    expect(plan.add.map(r => r.key)).toEqual(['n']);
    expect(plan.remove.map(r => r._id)).toEqual(['id-a']);
    expect(changeCounts(plan.changes)).toBe('1 request added, 1 removed.');
  });
});

describe('[SHARE-SERVERS] servers on a link: host variable, coverage, the fix, the choice, the live check', () => {
  const servers = [{ name: 'Local', address: 'http://localhost:3000', live: false }, { name: 'Production', address: 'https://api.acme.test', live: true, default: true }];

  it('finds the host variable the requests use, else baseUrl', () => {
    expect(leadingVariable('{{ apiUrl }}/x')).toBe('apiUrl');
    expect(leadingVariable('https://{{host}}/x')).toBeNull();
    expect(leadingVariable('{{$guid}}/x')).toBeNull();
    expect(hostVariableOf(['{{apiUrl}}/a', '{{apiUrl}}/b', '{{other}}/c', 'https://x.test'])).toBe('apiUrl');
    expect(hostVariableOf(['https://x.test'])).toBe('baseUrl');
    expect(originOf('HTTP://LocalHost:3000/login?x=1')).toBe('http://localhost:3000');
    expect(originOf('{{baseUrl}}/x')).toBe('');
  });

  it('lists the requests that do not use it, and the server whose address equals theirs', () => {
    const reqs = [{ name: 'Get', url: '{{baseUrl}}/orders' }, { name: 'Login', url: 'http://localhost:3000/login' }, { name: 'Health', url: 'https://status.acme.test/health' }, { name: 'Lookalike', url: 'http://localhost:30001/x' }];
    const c = serverCoverage(reqs, 'baseUrl', servers);
    expect([c.uses, c.total]).toEqual([1, 4]);
    expect(c.hard.map(h => [h.req.name, h.match?.name ?? null])).toEqual([['Login', 'Local'], ['Health', null], ['Lookalike', null]]);
  });

  it('the fix puts the variable in front, keeping the path; an address with a path matches only under it', () => {
    expect(withHostVariable('http://localhost:3000/login?u=1', 'http://localhost:3000/', 'baseUrl')).toBe('{{baseUrl}}/login?u=1');
    expect(onAddress('https://api.acme.test/v1/orders', 'https://api.acme.test/v1')).toBe(true);
    expect(onAddress('https://api.acme.test/v10/orders', 'https://api.acme.test/v1')).toBe(false);
    expect(onAddress('https://api.acme.test', 'https://api.acme.test')).toBe(true);
    expect(withHostVariable('https://api.acme.test/v1/orders', 'https://api.acme.test/v1', 'baseUrl')).toBe('{{baseUrl}}/orders');
  });

  it('the page starts on the default, keeps a known pick, and offers Other address only with a switch', () => {
    expect(pickedServer(servers, undefined)).toBe(servers[1]);
    expect(pickedServer(servers, 'Local')).toBe(servers[0]);
    expect(pickedServer(servers, 'Gone')).toBe(servers[1]);
    expect(pickedServer(servers, 'other')).toBe('other');
    expect(pickedServer([servers[0]], 'other')).toBe(servers[0]);
    expect(pickedServer([], undefined)).toBeNull();
  });

  it('asks before POST, PUT, PATCH and DELETE through the host variable to a live server only', () => {
    const prod = servers[1];
    expect(needsLiveConfirm({ method: 'POST', url: '{{baseUrl}}/orders' }, prod, 'baseUrl')).toBe(true);
    expect(needsLiveConfirm({ method: 'delete', url: '{{baseUrl}}/orders/1' }, prod, 'baseUrl')).toBe(true);
    expect(needsLiveConfirm({ method: 'GET', url: '{{baseUrl}}/orders' }, prod, 'baseUrl')).toBe(false);
    expect(needsLiveConfirm({ method: 'HEAD', url: '{{baseUrl}}/orders' }, prod, 'baseUrl')).toBe(false);
    expect(needsLiveConfirm({ method: 'POST', url: 'https://status.acme.test/x' }, prod, 'baseUrl')).toBe(false);
    expect(needsLiveConfirm({ method: 'POST', url: '{{baseUrl}}/orders' }, servers[0], 'baseUrl')).toBe(false);
    expect(needsLiveConfirm({ method: 'POST', url: '{{baseUrl}}/orders' }, 'other', 'baseUrl')).toBe(false);
  });
});

describe('COLLECTION-ENV: environments attached to a collection', () => {
  const env = (id: string, keys: string[]) => ({ _id: id, name: id, variables: keys.map((key) => ({ key, value: 'v', enabled: true })) }) as any;
  it('lists attached environments in order (default first), only those this user can read', () => {
    const envs = [env('dev', ['a']), env('stg', ['a', 'b'])];
    expect(attachedEnvironments({ environmentIds: ['stg', 'gone', 'dev'] }, envs).map((e) => e._id)).toEqual(['stg', 'dev']);
    expect(attachedEnvironments(undefined, envs)).toEqual([]);
    expect(collectionsOfEnvironment('dev', [{ _id: 'c1', environmentIds: ['dev'] }, { _id: 'c2', environmentIds: ['stg', 'dev'] }, { _id: 'c3' }] as any).map((x) => [x.collection._id, x.isDefault])).toEqual([['c1', true], ['c2', false]]);
  });
  it('names what an environment misses (Globals count) and joins names with or', () => {
    expect(missingIn(env('dev', ['a']), ['a', 'b', 'g'], env('globals', ['g']))).toEqual(['b']);
    // R5-ENV-MISSING-HINT: collection / profile variables count as defined, names scripts set are not asked for.
    expect(missingIn(env('dev', ['a']), ['a', 'b', 'c'], null, ['b'])).toEqual(['c']);
    expect(scriptSetNames(["pm.environment.set('token', 1); pm.variables.set(\"id\", 2)", undefined, 'x.get("y")'])).toEqual(['token', 'id']);
    expect([namesOr([]), namesOr(['dev']), namesOr(['dev', 'stg']), namesOr(['dev', 'stg', 'qa'])]).toEqual(['', 'dev', 'dev or stg', 'dev, stg or qa']);
  });
  it('R5-ENV-LIMITED-TABS: the tab of an environment that left the list closes', () => {
    const closed = vi.fn();
    const orig = useRequestStore.getState().closeEnvironmentTab;
    useRequestStore.setState({ closeEnvironmentTab: closed });
    useEnvironmentStore.setState({ environments: [env('stg', [])] });
    closeTabsOfGoneEnvironments([env('dev', []), env('stg', [])]);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledWith('dev');
    useRequestStore.setState({ closeEnvironmentTab: orig });
  });
  it('R6-DEMOTE-TOASTS: only environments whose tab was open are toasted, in one toast', () => {
    useToastStore.setState({ toasts: [] });
    useRequestStore.setState({ tabs: [{ tabId: 't1', tabType: 'environment', environmentId: 'a' }, { tabId: 't2', tabType: 'environment', environmentId: 'b' }, { tabId: 't3', tabType: 'environment', environmentId: 'c' }] as any });
    useEnvironmentStore.setState({ environments: [env('keep', [])] });
    closeTabsOfGoneEnvironments([env('a', []), env('b', []), env('c', []), env('d', []), env('keep', [])]);
    const toasts = useToastStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(`${toasts[0].title} ${toasts[0].message}`).toBe('3 environment tabs were closed: a, b and c They are not attached to a collection shared with you.');
  });
  it('R5-ENV-ATTACH-HINT: names the collections an editor may only view', () => {
    useAuthStore.setState({ user: { id: 'u' } as any, activeWorkspace: { _id: 'w', myRole: 'editor' } as any });
    const cols = [{ _id: 'a', name: 'A', myRole: 'viewer' }, { _id: 'b', name: 'B', myRole: 'editor' }, { _id: 'c', name: 'C', myRole: 'viewer', environmentIds: ['e1'] }] as any;
    useCollectionStoreCols(cols);
    expect(collectionsWithoutAttachRight('e1', cols).map((c) => c._id)).toEqual(['a']);
  });
});

describe('[R5-SHARE-BLANKS] withBlanks', () => {
  it('sends an empty value, not the literal {{name}}, for a variable sent with blanks', () => {
    const look = withBlanks(makeShareLookup({}, [{ key: 'base', value: 'https://x.test' }]), ['apiKey']);
    const out = buildShareSend({ method: 'GET', url: '{{base}}/a?k={{apiKey}}', headers: [{ key: 'X-Key', value: '{{apiKey}}', enabled: true }], auth: { type: 'none' }, body: { mode: 'none' } }, look);
    expect(out.url).toBe('https://x.test/a?k=');
    expect(JSON.stringify(out)).not.toContain('{{apiKey}}');
  });
});

describe('[R5-SHARE-SNAPSHOT-WS][R5-SHARE-DUP-COPY] share copy targets', () => {
  it('snapshots go to the personal workspace, else the open one', async () => {
    const { snapshotTarget } = await import('./shareDrafts');
    const alice = { _id: 'a', name: 'Alice team' }; const mine = { _id: 'p', name: 'Bob', isPersonal: true };
    expect(snapshotTarget([alice, mine], alice)).toBe(mine);
    expect(snapshotTarget([alice], alice)).toBe(alice);
  });
  it('[R6-SNAPSHOT-TARGET] never picks another user\'s personal workspace', async () => {
    const { snapshotTarget } = await import('./shareDrafts');
    const alicePersonal = { _id: 'ap', name: 'Alice', isPersonal: true, ownerId: 'alice' };
    const mine = { _id: 'p', name: 'Bob', isPersonal: true, ownerId: 'bob' };
    expect(snapshotTarget([alicePersonal, mine], alicePersonal, 'bob')).toBe(mine);
    expect(snapshotTarget([alicePersonal], alicePersonal, 'bob')).toBe(alicePersonal);
  });
  it('finds a synced copy of the same link only', async () => {
    const { findSyncedCopy } = await import('./shareDrafts');
    const cols = [{ _id: '1', shareOrigin: { shortId: 'A' } }, { _id: '2' }];
    expect(findSyncedCopy(cols, 'A')?._id).toBe('1');
    expect(findSyncedCopy(cols, 'B')).toBeUndefined();
  });
});

describe('[R5-SHARE-SAVE-ACCOUNT] registrationOpen', () => {
  it('is closed with no email link and no provider, open with an email link', async () => {
    const { registrationOpen } = await import('./guestMode');
    expect(registrationOpen({ emailRegistration: false })).toBe(false);
    expect(registrationOpen({ emailRegistration: true })).toBe(true);
  });
});

describe('[UX6-1] Missing variables dialog helpers', () => {
  it('lists the scopes in dialog order: environment only when one is active, Personal always', () => {
    expect(missingScopes({ hasEnvironment: true, hasCollection: true, canWrite: true }).map(o => o.value))
      .toEqual(['environment', 'collection', 'global', 'profile']);
    expect(missingScopes({ hasEnvironment: false, hasCollection: true, canWrite: true }).map(o => o.value))
      .toEqual(['collection', 'global', 'profile']);
  });

  it('defaults to the active environment, then the collection, then Global, then Personal', () => {
    expect(defaultMissingScope({ hasEnvironment: true, hasCollection: true, canWrite: true })).toBe('environment');
    expect(defaultMissingScope({ hasEnvironment: false, hasCollection: true, canWrite: true })).toBe('collection');
    expect(defaultMissingScope({ hasEnvironment: false, hasCollection: false, canWrite: true })).toBe('global');
  });

  it('a viewer can only save to Personal, so that is the default and the only enabled option', () => {
    const opts = missingScopes({ hasEnvironment: true, hasCollection: true, canWrite: false });
    expect(opts.filter(o => o.enabled).map(o => o.value)).toEqual(['profile']);
    expect(defaultMissingScope({ hasEnvironment: true, hasCollection: true, canWrite: false })).toBe('profile');
  });

  it('names the first request that uses a variable and counts the others', () => {
    expect(missingUsedIn(['Get order › URL'])).toBe('Get order');
    expect(missingUsedIn(['Get order › URL', 'Get order › Headers', 'Get profile › URL'])).toBe('Get order and 1 more');
    expect(missingUsedIn([])).toBe('');
  });

  it('the primary button is enabled only when every value is typed (spaces count as nothing)', () => {
    expect(allValuesTyped(['apiKey'], { apiKey: 'abc' })).toBe(true);
    expect(allValuesTyped(['apiKey'], { apiKey: '' })).toBe(false);
    expect(allValuesTyped(['a', 'b'], { a: 'x' })).toBe(false);
    expect(allValuesTyped(['a', 'b'], { a: 'x', b: '   ' })).toBe(false);
  });
});

describe('[R5-SHARE-REVOKED-POLL] a revoked link is asked about once', () => {
  it('stops polling /version after a 404, even for another copy or a later load', async () => {
    const { checkCopy, useCopyStore } = await import('../components/share/ShareCopyBar');
    const fetchMock = vi.fn(async () => new Response('{}', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    localStorage.clear();
    const col = (id: string) => ({ _id: id, shareOrigin: { shortId: 'GONE1', v: '1' } }) as any;
    await checkCopy(col('c1'));
    await checkCopy(col('c2'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useCopyStore.getState().byId.c2?.status).toBe('off');
    vi.unstubAllGlobals();
  });
});

describe('R6-ACTIVITY-WORDING', () => {
  it('names where a request went, which environment was deleted and which collection a link shares', async () => {
    const { activityText } = await import('./auditActions');
    expect(activityText({ action: 'request.move', details: { requestName: 'X', toName: 'Folder A' } })).toEqual({ verb: 'moved request', name: 'X', extra: ' to “Folder A”' });
    expect(activityText({ action: 'environment.delete', details: { name: 'Dev' } })).toMatchObject({ verb: 'deleted an environment', name: 'Dev' });
    expect(activityText({ action: 'share.create', details: { collectionName: 'Pets' } }).extra).toBe(' for “Pets”');
  });
});

describe('[UX-1230-37] a deleted collection in Activity', () => {
  it('is named; an older entry without a name keeps its text', async () => {
    const { activityText } = await import('./auditActions');
    expect(activityText({ action: 'collection.delete', details: { name: 'Pets' } })).toEqual({ verb: 'deleted collection', name: 'Pets', extra: '' });
    expect(activityText({ action: 'collection.delete', details: {} })).toEqual({ verb: 'deleted a collection', name: '', extra: '' });
  });
});

describe('[UX-1230-14] an unclosed {{ is not a variable', () => {
  it('does not ask about `to"` for a token of {{to', () => {
    const fields = { auth: { type: 'bearer', bearer: { token: '{{to' } }, body: { mode: 'raw', raw: '{"a":"{{x"}}' } };
    expect(findMissingVariables([{ label: 'R', fields }], [])).toEqual([]);
    expect([...usedVariableNames({ body: fields.body })]).toEqual([]);
  });
});

describe('WS-Security on the public share page', () => {
  const lookup = (n: string) => ({ u: 'dana', p: 'secret' } as Record<string, string>)[n];
  const send = (raw: string) => buildShareSend({ method: 'POST', url: 'https://x.test', headers: [], auth: { type: 'wsse', wsse: { username: '{{u}}', password: '{{p}}' } }, body: { mode: 'raw', rawLanguage: 'xml', raw } }, lookup);

  it('adds the header to a SOAP body, and says when it cannot', () => {
    const out = send('<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body/></s:Envelope>');
    expect(out.body).toContain('<wsse:Username>dana</wsse:Username>');
    expect(out).not.toHaveProperty('wsseNote');
    expect(send('<a/>')).toMatchObject({ body: '<a/>', wsseNote: 'Sent without the WS-Security header: the body is not a SOAP envelope.' });
  });
});
