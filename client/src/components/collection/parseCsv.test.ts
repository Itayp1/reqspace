/// <reference types="node" />
import { describe, it, expect, vi } from 'vitest';
import { compareVersions, listedVersions, parseChangelog, unseenVersions, whatsNewOnOpen } from '../../utils/changelog';
import { looksImportable } from '../../utils/importable';
import { parseCsv, iterationsNote, noDataRowsNote, dataFileProblem, parseDataFile } from '../../utils/dataFile';
import { askScriptHost, takeBlockedHosts, useScriptHostStore } from '../../store/scriptHostStore';
import { environmentFileName, renameAttached } from '../../utils/collectionEnvironments';
import { capBody, failedRows, jumpIndex, reportFileName, toJson, requestPassed, toHtml, toJUnit, inTreeOrder, truncatedNote, runnerCommand, newmanCommand, newmanGaps, newmanUntested, connectionError, collectionExportName, type RunReport } from '../../utils/runReport';
import { runCollection } from '../../cli/run';
import { environmentFile, exportCollection } from '../../utils/exportFiles';
import api from '../../api/axios';
import { toPostmanCollection } from '../../../../server/src/utils/postmanCollection';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('parseCsv', () => {
  it('handles quoted commas, escaped quotes, CRLF, BOM, blank lines and Hebrew', () => {
    const csv = '﻿name,note,city\r\n"Doe, John","say ""hi""",תל אביב\r\n\r\nJane,,\r\nBob\r\n';
    expect(parseCsv(csv)).toEqual([
      { name: 'Doe, John', note: 'say "hi"', city: 'תל אביב' },
      { name: 'Jane', note: '', city: '' },
      { name: 'Bob', note: '', city: '' },
    ]);
  });
  it('returns [] for empty input', () => {
    expect(parseCsv('')).toEqual([]);
    expect(parseCsv('a,b\n')).toEqual([]);
  });
});

describe('run reports', () => {
  const report: RunReport = {
    collection: 'בדיקות <b>"&',
    exportedAt: '2026-12-11T00:00:00.000Z',
    iterations: 1,
    results: [
      { requestId: '1', name: 'ok', method: 'GET', url: '{{base}}/a', status: 200, time: 1500, passed: true, tests: [] },
      { requestId: '2', name: '<script>alert(1)</script>', method: 'GET', url: 'http://x/?a="b"&c', status: 200, time: 10, passed: false, tests: [{ name: 'fine', passed: true }, { name: 'body', passed: false, error: 'expected \u0000"a"\n<b>' }] },
      { requestId: '3', name: 'down', method: 'GET', status: 500, time: 0, passed: false, error: 'ECONNREFUSED', tests: [] },
      { requestId: '4', name: 'broken script', method: 'GET', status: 200, time: 5, passed: false, tests: [{ name: 'Script execution', passed: false, error: 'x is not defined' }] },
      { requestId: '5', name: 'no tests, 401', method: 'GET', status: 401, time: 5, passed: false },
      { requestId: '6', name: 'later', method: 'GET' },
    ],
  };

  it('writes JUnit XML that parses, with a suite per request and the right outcomes', () => {
    const doc = new DOMParser().parseFromString(toJUnit(report), 'application/xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    const root = doc.documentElement;
    expect(root.getAttribute('name')).toBe(report.collection);
    expect(['tests', 'failures', 'errors', 'skipped', 'time'].map((a) => root.getAttribute(a))).toEqual(['7', '2', '2', '1', '1.520']);
    const cases = [...doc.querySelectorAll('testcase')].map((c) => `${c.getAttribute('classname')}|${c.getAttribute('name')}|${c.firstElementChild?.tagName ?? 'ok'}`);
    expect(cases).toEqual([
      'ok|HTTP status is 2xx or 3xx|ok', '<script>alert(1)</script>|fine|ok', '<script>alert(1)</script>|body|failure',
      'down|Request|error', 'broken script|Script execution|error', 'no tests, 401|HTTP status is 2xx or 3xx|failure', 'later|Not run|skipped',
    ]);
    expect(doc.querySelector('failure')!.getAttribute('message')).toBe('expected "a"\n<b>');
  });

  it('writes a self-contained HTML report with everything escaped and failures first', () => {
    const html = toHtml(report);
    expect(html).not.toMatch(/<script|<b>"|src=|href=/);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.title).toBe(`Run report: ${report.collection}`);
    expect(doc.querySelector('.chips')!.textContent).toBe('4 failed1 passed1 not run');
    expect([...doc.querySelectorAll('tbody tr')].map((tr) => tr.lastElementChild!.textContent)).toEqual(['Failed', 'Failed', 'Failed', 'Failed', 'Passed', 'Not run']);
    expect(doc.querySelector('tbody tr bdi')!.textContent).toBe('<script>alert(1)</script>');
  });

  it('RUNNER-RERUN: Rerun failed picks the rows that ran and failed', () => {
    expect(failedRows(report.results)).toEqual([1, 2, 3, 4]);
    expect(failedRows([])).toEqual([]);
  });

  it('RUNNER-DETAILS: row details keep bodies up to a cap, and reports leave them out', () => {
    expect(capBody('abcdef', 4)).toEqual({ text: 'abcd', truncated: true, size: 6 });
    expect(capBody('abc', 4)).toEqual({ text: 'abc', truncated: false });
    expect(capBody(undefined)).toEqual({ text: '', truncated: false });
    // R4-TRUNC-NOTE: a cut body says how much of how much is shown.
    expect(truncatedNote(300 * 1024)).toBe('Truncated: showing 256 KB of 300.0 KB');
    expect(truncatedNote(3 * 1024 * 1024)).toBe('Truncated: showing 256 KB of 3.0 MB');
    expect(capBody({ _isFormData: true, items: [{ type: 'text', key: 'a', value: '1' }, { type: 'file', key: 'f', filename: 'x.png' }] }).text).toBe('a: 1\nf: [file x.png]');
    const withDetails: RunReport = { ...report, results: [{ ...report.results[0], details: { method: 'GET', url: 'http://h/a', requestHeaders: { Authorization: 'Bearer s3cret' }, responseBody: 'body' } }] };
    const json = toJson(withDetails);
    expect(json).not.toMatch(/s3cret|details/);
    expect(JSON.parse(json).results[0].url).toBe('{{base}}/a');
  });

  it('[R4-CI-FLAGS] the Run in CI command follows the runner settings', () => {
    const base = 'docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/work" -w /work itayp/reqspace:1.2.3 reqspace run collection.json';
    const tail = ' --reporter junit --out results.xml';
    expect(runnerCommand('1.2.3', {})).toBe(base + tail);
    expect(runnerCommand('1.2.3', { environment: true, globals: true, bail: true, dataFile: 'my data.csv', iterations: 3 }))
      .toBe(`${base} -e environment.json -g globals.json -d 'my data.csv' -n 3 --bail${tail}`);
    expect(runnerCommand('1.2.3', { dataFile: 'data.csv', iterations: 1 })).toBe(`${base} -d data.csv${tail}`);
  });

  it('names the files, keeping Unicode letters', () => {
    expect(reportFileName('בדיקות API/1', 'junit')).toBe('בדיקות_API_1-run-junit.xml');
    expect(reportFileName('', 'html')).toBe('collection-run-report.html');
  });

  it('passes and jumps by the runner rules', () => {
    expect([requestPassed(500, []), requestPassed(500, [{ name: 't', passed: true }]), requestPassed(200, [], [{ name: 'Script execution', passed: false }])]).toEqual([false, true, false]);
    const list = [{ name: 'a', _id: '1' }, { name: 'b', _id: '2' }];
    expect([jumpIndex(list, 0, 'b'), jumpIndex(list, 1, '1'), jumpIndex(list, 1, 'nope'), jumpIndex(list, 1, undefined)]).toEqual([0, -1, 1, 1]);
  });
});

describe('NEWMAN: the exported files run under Newman, Postman\'s command-line runner', () => {
  it('the Run in CI command follows the runner settings and passes secrets from the CI', () => {
    expect(newmanCommand({})).toBe('npx newman run collection.json -r cli,junit --reporter-junit-export results.xml');
    expect(newmanCommand({ environment: true, globals: true, dataFile: 'my data.csv', iterations: 3, bail: true, secrets: { environment: ['apiKey', 'db pass'], globals: ['org-token'] } }))
      .toBe(`npx newman run collection.json -e environment.json -g globals.json -d 'my data.csv' -n 3 --bail --env-var apiKey="$APIKEY" --env-var 'db pass='"$DB_PASS" --global-var org-token="$ORG_TOKEN" -r cli,junit --reporter-junit-export results.xml`);
  });

  it('COLLECTION-ENV: -e names the selected environment\'s file', () => {
    expect(environmentFileName('dev')).toBe('dev.postman_environment.json');
    expect(environmentFileName('a/b: c')).toBe('a_b_ c.postman_environment.json');
    expect(newmanCommand({ environment: true, environmentFile: 'dev.postman_environment.json' })).toBe('npx newman run collection.json -e dev.postman_environment.json -r cli,junit --reporter-junit-export results.xml');
    expect(runnerCommand('1.2.3', { environment: true, environmentFile: 'my env.postman_environment.json' })).toContain(` -e 'my env.postman_environment.json' --reporter junit`);
  });

  it('R5-RUN-NEWMAN-404: names the requests without tests (Newman exits 0 for their 4xx/5xx)', () => {
    expect(newmanUntested([
      { name: 'checked', testScript: 'pm.test("ok", () => {})' },
      { name: 'bare' },
      { name: 'blank', testScript: '  ' },
    ])).toEqual(['bare', 'blank']);
    expect(newmanUntested([{ name: 'bare' }], 'pm.test("all", () => {})')).toEqual([]);
  });

  it('R5-RUN-DATA-ITERATIONS: says when a data file changed the typed iterations, and which have no data row', () => {
    expect(iterationsNote(2, 4, 'pets.csv')).toBe('Iterations set to 4, the rows of pets.csv');
    expect(iterationsNote(4, 4, 'pets.csv')).toBe('');
    expect(noDataRowsNote(5, 2)).toBe('Iterations 3-5 have no data row');
    expect(noDataRowsNote(3, 2)).toBe('Iteration 3 has no data row');
    expect(noDataRowsNote(2, 2)).toBe('');
  });

  it('R5-RUN-FAILED-FETCH: a dead host says which host could not be reached', () => {
    expect(connectionError(new TypeError('Failed to fetch'), 'http://localhost:3999/pets?x=1')).toBe('Could not connect to localhost:3999');
    expect(connectionError(new Error('Network Error'), 'https://api.example.com/a')).toBe('Could not connect to api.example.com');
    expect(connectionError(new Error('Request timed out'), 'http://localhost:3999/')).toBe('Request timed out');
    expect(connectionError(new TypeError('Failed to fetch'), '')).toBe('Failed to fetch');
  });

  it('R5-RUN-SENDREQUEST-BLOCKED: a script call the runner blocks is remembered and the log says how to allow it', async () => {
    useScriptHostStore.setState({ hosts: [], prompts: false });
    takeBlockedHosts();
    expect(await askScriptHost('http://192.168.1.5:8080/x')).toBe(false);
    expect(await askScriptHost('http://192.168.1.5:8080/y')).toBe(false);
    expect(takeBlockedHosts()).toEqual(['192.168.1.5:8080']);
    expect(takeBlockedHosts()).toEqual([]);
    useScriptHostStore.setState({ prompts: true });
  });

  it('[UX-G11] a prompt says who asked and what it read, and a host the user blocks is remembered', async () => {
    useScriptHostStore.setState({ hosts: [], prompts: true, questions: [] });
    takeBlockedHosts();
    const asked = askScriptHost('http://b\u00fccher.example/x', { phase: 'pre-request', requestName: 'Create order', reads: [{ name: 'token', secret: true }] });
    const q = useScriptHostStore.getState().questions[0] as any;
    expect(q.host).toBe('xn--bcher-kva.example');
    expect(q.url).toBe('http://xn--bcher-kva.example/x');
    expect(q.source).toEqual({ phase: 'pre-request', requestName: 'Create order', reads: [{ name: 'token', secret: true }] });
    await useScriptHostStore.getState().answer(q.host, false, false);
    expect(await asked).toBe(false);
    expect(takeBlockedHosts()).toEqual(['xn--bcher-kva.example']);
  });

  it('lists the requests that use what only reqSpace has', () => {
    expect(newmanGaps([
      { name: 'plain', url: '{{baseUrl}}/a', testScript: 'pm.test("ok", () => pm.response.to.have.status(200)); const x = require("lodash");' },
      { name: 'upload', body: { mode: 'form-data', formData: [{ key: 'f', type: 'file', var: 'doc' }] } },
      { name: 'raw file', body: { mode: 'binary' } },
      { name: 'temp', body: { mode: 'raw', raw: '{"a":"{{temp.pic}}"}' } },
      { name: 'filevar', body: { mode: 'raw', raw: '{{logo}}' } },
      { name: 'ws', settings: { connection: { kind: 'ws' } } },
      { name: 'scripts', preRequestScript: 'use((req, res, next) => next()); req.headers.set("a", "1")', testScript: 'const r = await axios.get("x"); reqSpace.setNextRequest(null); xpath("//a", x); pm.require("lodash")' },
    ], ['logo'])).toEqual([
      { name: 'upload', reasons: ['a file field'] },
      { name: 'raw file', reasons: ['a file body'] },
      { name: 'temp', reasons: ['a temporary file ({{temp.…}})'] },
      { name: 'filevar', reasons: ['the file variable {{logo}}'] },
      { name: 'ws', reasons: ['a WebSocket / Socket.IO / SSE connection'] },
      { name: 'scripts', reasons: ['script uses use() middleware', 'script uses axios', 'script uses reqSpace.setNextRequest', 'script uses req.headers / req.variables', 'script uses xpath()', 'script uses pm.require() (write require())'] },
    ]);
  });

  it('R5-ENV-SAME-NAME-IMPORT: a collection imported with its environments points at the renamed ones', () => {
    const doc = { info: {}, _reqspace: { environments: ['Mock local', 'Prod'] } };
    expect(renameAttached(doc, new Map([['Mock local', 'Mock local (2)']]))._reqspace.environments).toEqual(['Mock local (2)', 'Prod']);
    expect(renameAttached(doc, new Map())).toBe(doc);
  });

  it('R5-ENV-EXPORT-UNTICKED: the collection file names its environments only when asked', async () => {
    const file = async (withEnvs: boolean) => {
      const spy = vi.spyOn(api, 'get').mockResolvedValue({ data: { info: {}, _reqspace: { environments: ['dev'], other: 1 } } } as any);
      let text = '';
      const create = vi.fn((b: Blob) => { void b.text().then((t) => { text = t; }); return 'blob:x'; });
      Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
      await exportCollection('c1', 'C', true, withEnvs);
      await new Promise((r) => setTimeout(r, 10));
      spy.mockRestore();
      return JSON.parse(text);
    };
    expect((await file(true))._reqspace.environments).toEqual(['dev']);
    expect((await file(false))._reqspace).toEqual({ other: 1 });
  });

  it('the files are Postman\'s formats', () => {
    const c = toPostmanCollection({ _id: 'c1', name: 'C', variables: [] }, [], [], { includeSecrets: true });
    expect(c.info).toMatchObject({ _postman_id: 'c1', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' });
    const env = environmentFile('Staging', [{ key: 'a', currentValue: '1' }, { key: 'k', currentValue: 's', isSecret: true }]);
    expect(env).toMatchObject({ name: 'Staging', _postman_variable_scope: 'environment', values: [{ key: 'a', value: '1', type: 'default', enabled: true }, { key: 'k', value: '', type: 'secret', enabled: true }] });
    expect(env.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(environmentFile(undefined, [], true)).toMatchObject({ name: 'Globals', _postman_variable_scope: 'globals', _reqSpace_variable_scope: 'globals' });
  });

  // Newman itself (a devDependency of the client): skipped only where it is not installed yet.
  const newmanBin = (() => { try { return createRequire(import.meta.url).resolve('newman/bin/newman.js'); } catch { return ''; } })();
  it.skipIf(!newmanBin)('a collection like real users have runs under Newman with every assertion passing', async () => {
    // The API under test: a login that wants the secret key, then calls that need its token.
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const url = new URL(req.url!, 'http://x');
        const send = (status: number, data: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
        const token = /^Bearer tok-(\w+)$/.exec(String(req.headers.authorization))?.[1];
        if (req.method === 'POST' && url.pathname === '/login') {
          const { user, key } = JSON.parse(body);
          return key === 's3cret' ? send(200, { token: `tok-${user}` }) : send(401, { error: 'bad key' });
        }
        // Items take the org key (the request's own auth, from Globals) in place of the token.
        const item = /^\/items\/(\w+)$/.exec(url.pathname);
        if (req.method === 'POST' && item) {
          return req.headers['x-org'] === 'acme' && !token ? send(201, { id: item[1], qty: new URLSearchParams(body).get('qty') }) : send(401, { error: 'org key only' });
        }
        if (!token) return send(401, { error: 'no token' });
        if (req.method === 'GET' && url.pathname === '/me') return send(200, { user: token, name: url.searchParams.get('name'), trace: req.headers['x-trace'] });
        if (req.method === 'POST' && url.pathname === '/graphql') {
          const { query, variables } = JSON.parse(body);
          return send(200, { data: { hello: `${query.includes('hello') ? 'hi' : '?'} ${variables.name}` } });
        }
        send(404, {});
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const dir = mkdtempSync(join(tmpdir(), 'reqspace-newman-'));
    try {
      const port = (server.address() as AddressInfo).port;
      const collection = {
        _id: 'col-1', name: 'Shop API', description: 'The shop',
        auth: { type: 'bearer', bearer: { token: '{{token}}' } },
        variables: [{ key: 'user', value: 'ada', enabled: true }],
        preRequestScript: "pm.variables.set('startedAt', Date.now());",
        testScript: "pm.test('answers in time', () => pm.expect(pm.response.responseTime).to.be.below(5000));",
      };
      const folders = [
        { _id: 'f-auth', name: 'Auth', parentFolderId: null, order: 0, auth: { type: 'none' } },
        { _id: 'f-shop', name: 'Shop', parentFolderId: null, order: 1, auth: { type: 'inherit' }, preRequestScript: "pm.environment.set('trace', 'run-' + pm.iterationData.get('name'));" },
      ];
      const requests = [
        {
          _id: 'r-login', folderId: 'f-auth', order: 0, name: 'Login', method: 'POST', url: '{{baseUrl}}/login', params: [], headers: [],
          auth: { type: 'inherit' }, body: { mode: 'raw', rawLanguage: 'json', raw: '{"user":"{{user}}","key":"{{apiKey}}"}' },
          testScript: "pm.test('logged in', () => { pm.response.to.have.status(200); pm.expect(pm.response.json().token).to.equal('tok-ada'); });\npm.environment.set('token', pm.response.json().token);",
        },
        {
          _id: 'r-me', folderId: 'f-shop', order: 0, name: 'Me', method: 'GET', url: '{{baseUrl}}/me?name={{name}}', params: [{ key: 'name', value: '{{name}}', enabled: true }, { key: 'debug', value: '1', enabled: false }],
          headers: [{ key: 'X-Trace', value: '{{trace}}', enabled: true }], auth: { type: 'inherit' }, body: { mode: 'none' },
          testScript: "const b = pm.response.json();\npm.test('the token from Login', () => pm.expect(b.user).to.equal('ada'));\npm.test('the data row', () => pm.expect(b.name).to.equal(pm.iterationData.get('name')));\npm.test('the folder script', () => pm.expect(b.trace).to.equal('run-' + pm.iterationData.get('name')));",
        },
        {
          _id: 'r-item', folderId: 'f-shop', order: 1, name: 'Add item', method: 'POST', url: '{{baseUrl}}/items/:id', params: [],
          headers: [], auth: { type: 'header', header: { key: 'X-Org', value: '{{org}}' } }, body: { mode: 'urlencoded', urlencoded: [{ key: 'qty', value: '{{qty}}', enabled: true }] },
          settings: { pathVariables: [{ key: 'id', value: '{{itemId}}' }] },
          testScript: "pm.test('created', () => pm.response.to.have.status(201));\npm.test('the path variable and form', () => pm.expect(pm.response.json()).to.include({ id: String(pm.iterationData.get('itemId')), qty: String(pm.iterationData.get('qty')) }));",
        },
        {
          _id: 'r-gql', folderId: null, order: 0, name: 'GraphQL', method: 'POST', url: '{{baseUrl}}/graphql', params: [], headers: [], auth: { type: 'inherit' },
          body: { mode: 'graphql', graphql: { query: 'query { hello(name: $name) }', variables: '{"name":"{{name}}"}' } },
          testScript: "pm.test('graphql', () => pm.expect(pm.response.json().data.hello).to.equal('hi ' + pm.iterationData.get('name')));",
        },
      ];
      const files = {
        'collection.json': toPostmanCollection(collection, folders, requests, { includeSecrets: true }),
        // The secret is not in the file (a viewer's export): the command passes it with --env-var.
        'environment.json': environmentFile('Local', [{ key: 'baseUrl', currentValue: `http://127.0.0.1:${port}` }, { key: 'apiKey', currentValue: '', isSecret: true }]),
        'globals.json': environmentFile(undefined, [{ key: 'org', currentValue: 'acme' }], true),
      };
      for (const [name, json] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(json));
      writeFileSync(join(dir, 'data.csv'), 'name,itemId,qty\nAda,7,2\nGrace,9,5\n');
      // The panel's own command (secrets from the CI's variables), run as a shell would, with a JSON report to check.
      const command = newmanCommand({ environment: true, globals: true, dataFile: 'data.csv', iterations: 2, bail: true, secrets: { environment: ['apiKey'] } })
        .replace('npx newman', `"${process.execPath}" "${newmanBin}"`)
        .replace('-r cli,junit', '-r json,junit --reporter-json-export run.json');
      const out = await new Promise<{ code: number; text: string }>((resolve) => {
        execFile('/bin/sh', ['-c', command], { cwd: dir, env: { ...process.env, APIKEY: 's3cret' } }, (err, stdout, stderr) => resolve({ code: err ? Number((err as any).code ?? 1) : 0, text: stdout + stderr }));
      });
      expect(out.text).toBe('');
      const run = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')).run;
      expect(run.failures.map((f: any) => `${f.source?.name}: ${f.error?.message}`)).toEqual([]);
      expect(out.code).toBe(0);
      expect(run.stats.iterations).toMatchObject({ total: 2, failed: 0 });
      expect(run.stats.requests).toMatchObject({ total: 8, failed: 0 });
      // 1 + 3 + 2 + 1 tests of the requests, and the collection's own test on each of the 4: 11 per iteration.
      expect(run.stats.assertions).toMatchObject({ total: 22, failed: 0 });
      expect(readFileSync(join(dir, 'results.xml'), 'utf8')).toContain('<testsuites');
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('RUNNER-BAIL: the command-line run with --bail', () => {
  const req = (name: string) => ({ kind: 'request' as const, name, method: 'GET', url: `http://x.test/${name}`, params: [], headers: [], auth: { type: 'none' } as any, body: { mode: 'none' }, preRequestScript: '', testScript: '', description: '', settings: {}, examples: [] });
  const run = async (bail: boolean) => {
    const sent: string[] = [];
    const results = await runCollection({
      collection: { name: 'C', description: '', variables: [], auth: { type: 'none' } as any, preRequestScript: '', testScript: '', items: ['a', 'b', 'c'].map(req) },
      global: [], environment: [], profile: [], data: [], iterations: 2, delayMs: 0, bail,
      settings: { followRedirects: true, verifySsl: true, timeout: 0 },
    }, {
      send: async (r) => { sent.push(r.url); return { status: r.url.endsWith('/b') ? 500 : 200, statusText: '', headers: {}, body: '', size: 0, time: 0 } as any; },
      createWorker: () => { throw new Error('no scripts'); },
      log: () => {},
      onResult: () => {},
    });
    return { sent, results };
  };
  it('stops at the first failed request; the rest are not run', async () => {
    const { sent, results } = await run(true);
    expect(sent.map((u) => u.slice(-1))).toEqual(['a', 'b']);
    expect(results.map((r) => r.passed)).toEqual([true, false, undefined]);
  });
  it('[PERSONAL-SET] a script sets the Personal variable, and the next request uses it', async () => {
    const sent: string[] = [];
    const [login, use] = [{ ...req('login'), testScript: 'set' }, { ...req('use'), url: 'http://x.test/{{token}}' }];
    await runCollection({
      collection: { name: 'C', description: '', variables: [], auth: { type: 'none' } as any, preRequestScript: '', testScript: '', items: [login, use] },
      global: [], environment: [{ key: 'token', currentValue: 'env', enabled: true }], profile: [{ key: 'token', value: '', enabled: true }], data: [], iterations: 1, delayMs: 0, bail: false,
      settings: { followRedirects: true, verifySsl: true, timeout: 0 },
    }, {
      send: async (r) => { sent.push(r.url); return { status: 200, statusText: '', headers: {}, body: '', size: 0, time: 0 } as any; },
      createWorker: () => {
        const w: any = { terminate() {}, postMessage() { w.onmessage({ data: { type: 'result', testResults: [], variableWrites: [{ scope: 'environment', action: 'set', key: 'token', value: 'mine' }] } }); } };
        return w;
      },
      log: () => {}, onResult: () => {},
    });
    expect(sent).toEqual(['http://x.test/login', 'http://x.test/mine']);
  });
  it('without it, every request of every iteration runs', async () => {
    expect((await run(false)).sent).toHaveLength(6);
  });
});

// What's new: CHANGELOG.md is parsed at build time (utils/changelog.ts), and these rules decide when the card shows.
describe('parseChangelog', () => {
  const md = [
    '# What\'s new in reqSpace', '',
    '## 1.12.1 (2026-12-16)', '',
    '## 1.12.0 (2026-12-15)',
    '- Saved responses can be marked as "favorites".',
    '* A second line, with a star.',
    'Loose text is not a change.',
    '## 1.11.53',
    '- File variables.',
    '### Not a version',
    '- not listed',
    '## Unreleased',
    '- not listed either',
  ].join('\r\n');

  it('reads versions newest first, with or without a date, one item per "- " line, and skips versions with no lines', () => {
    expect(parseChangelog(md)).toEqual([
      { version: '1.12.0', date: '2026-12-15', items: ['Saved responses can be marked as "favorites".', 'A second line, with a star.'] },
      { version: '1.11.53', items: ['File variables.'] },
    ]);
  });
  it('gives an empty list for an empty file', () => { expect(parseChangelog('')).toEqual([]); });
});

describe('compareVersions', () => {
  it('compares number by number, not as text', () => {
    expect(compareVersions('1.12.0', '1.11.53')).toBeGreaterThan(0);
    expect(compareVersions('1.9.9', '1.10.0')).toBeLessThan(0);
    expect(compareVersions('1.11.53', '1.11.53')).toBe(0);
    expect(compareVersions('2', '1.99.99')).toBeGreaterThan(0);
  });
  it('ignores a -dev suffix and treats a missing part as 0', () => {
    expect(compareVersions('1.11.53-dev', '1.11.53')).toBe(0);
    expect(compareVersions('1.12', '1.12.0')).toBe(0);
  });
});

describe('whatsNewOnOpen', () => {
  const log = [
    { version: '1.12.2', items: ['c'] },
    { version: '1.12.0', items: ['b'] },
    { version: '1.11.53', items: ['a'] },
  ];
  it('first open: stores the running version and shows nothing', () => {
    expect(whatsNewOnOpen(log, '1.12.0', null)).toEqual({ store: '1.12.0', card: false });
  });
  it('same version, or a server that was rolled back: nothing, and the stored value is not lowered', () => {
    expect(whatsNewOnOpen(log, '1.12.0', '1.12.0')).toEqual({ card: false });
    expect(whatsNewOnOpen(log, '1.11.53', '1.12.0')).toEqual({ card: false });
  });
  it('newer, but no version in between has lines: stores it silently', () => {
    expect(whatsNewOnOpen(log, '1.13.1', '1.12.2')).toEqual({ store: '1.13.1', card: false });
  });
  it('only a patch newer (same middle number): stores it silently, even with lines', () => {
    expect(whatsNewOnOpen(log, '1.12.2', '1.12.0')).toEqual({ store: '1.12.2', card: false });
  });
  it('a new middle number with lines: the card once, and the version is stored right away', () => {
    expect(whatsNewOnOpen(log, '1.12.0', '1.11.53')).toEqual({ store: '1.12.0', card: true });
  });
  it('a build with no version number shows nothing', () => {
    expect(whatsNewOnOpen(log, 'dev', '1.11.53')).toEqual({ card: false });
  });
  it('never lists a version newer than the running one', () => {
    expect(listedVersions(log, '1.12.0').map((e) => e.version)).toEqual(['1.12.0', '1.11.53']);
    expect(unseenVersions(log, '1.12.0', '1.11.40').map((e) => e.version)).toEqual(['1.12.0', '1.11.53']);
    expect(unseenVersions(log, '1.12.0', null)).toEqual([]);
  });
});

// A .json / .yaml file dropped on the window opens Import only when its content is something Import takes.
describe('looksImportable', () => {
  it('takes OpenAPI, Postman / reqSpace collections and environment files', () => {
    expect(looksImportable({ openapi: '3.0.0', paths: {} })).toBe(true);
    expect(looksImportable({ swagger: '2.0' })).toBe(true);
    expect(looksImportable({ info: { name: 'C', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [] })).toBe(true);
    expect(looksImportable({ collection: { info: { name: 'C' }, item: [] } })).toBe(true);
    expect(looksImportable({ item: [{ name: 'r', request: { method: 'GET', url: 'https://x.test' } }] })).toBe(true);
    expect(looksImportable({ name: 'Env', values: [{ key: 'host', value: 'x' }], _postman_variable_scope: 'environment' })).toBe(true);
    expect(looksImportable({ name: 'Globals', values: [], _reqSpace_variable_scope: 'globals' })).toBe(true);
    expect(looksImportable({ name: 'Env', variables: [{ key: 'a', value: '1' }] })).toBe(true);
  });
  it('leaves any other JSON or YAML as a plain file', () => {
    expect(looksImportable({ customer: 'c-1', amount: 12 })).toBe(false);
    expect(looksImportable([{ info: {}, item: [] }])).toBe(false);
    expect(looksImportable({ name: 'package', version: '1.0.0', dependencies: {} })).toBe(false);
    expect(looksImportable({ name: 'x', values: [1, 2, 3] })).toBe(false);
    expect(looksImportable({ item: ['a', 'b'] })).toBe(false);
    expect(looksImportable('text')).toBe(false);
    expect(looksImportable(null)).toBe(false);
  });
});

describe('EXPLORE-R2-RUN-ORDER: the runner runs in the order of the sidebar', () => {
  it('folders first, depth-first, each by its own order; then the requests at the collection root', () => {
    const folders = [
      { _id: 'auth', parentFolderId: null, order: 1 },
      { _id: 'pets', parentFolderId: null, order: 0 },
      { _id: 'deep', parentFolderId: 'pets', order: 0 },
    ];
    const r = (name: string, folderId: string | null, order: number) => ({ _id: name, name, folderId, order });
    const requests = [r('Get token', 'auth', 0), r('List', 'pets', 0), r('Create', 'pets', 1), r('Root', null, 0), r('Deep', 'deep', 0)];
    expect(inTreeOrder(requests, folders).map(x => x.name)).toEqual(['Deep', 'List', 'Create', 'Get token', 'Root']);
  });
});

describe('R6 runner and export fixes', () => {
  it('[R6-ENV-EXPORT-RUNVALUES] an environment export writes the saved values, not what a script set', () => {
    const rows = [{ key: 'tok', initialValue: 'saved', currentValue: 'from-script', scriptOriginal: { key: 'tok', initialValue: 'saved', currentValue: '' }, scriptValue: 'from-script' },
      { key: 'added', initialValue: '', currentValue: 'x', scriptOriginal: null, scriptValue: 'x' }];
    expect(environmentFile('E', rows).values.map((v: any) => [v.key, v.value])).toEqual([['tok', 'saved']]);
  });

  it('[R6-RUN-COPY] the CLI commands name the file the export downloads', () => {
    expect(collectionExportName('My Pets API')).toBe('My_Pets_API.reqSpace_collection.json');
    expect(newmanCommand({ collectionFile: 'My_Pets_API.reqSpace_collection.json' })).toBe('npx newman run My_Pets_API.reqSpace_collection.json -r cli,junit --reporter-junit-export results.xml');
    expect(runnerCommand('1.2.3', { collectionFile: 'a b.json' })).toContain("reqspace run 'a b.json' --reporter");
  });

  it('[R6-RUN-BAD-DATAFILE] a data file that cannot be read is named, with a short reason', () => {
    const problem = (name: string, text: string) => { try { parseDataFile(name, text); return ''; } catch (e) { return dataFileProblem(name, e); } };
    expect(problem('bad.json', '{not json')).toBe('bad.json could not be read: not valid JSON. Remove it or choose another file.');
    expect(problem('empty.json', '')).toBe('empty.json could not be read: not valid JSON. Remove it or choose another file.');
    expect(problem('e.csv', '')).toBe('e.csv could not be read: Data file has no rows. Remove it or choose another file.');
    expect(problem('d.txt', 'a')).toBe('d.txt could not be read: Unsupported data file type (use .json or .csv). Remove it or choose another file.');
  });

  it('[R6-RESULTS-SETUP] the report names the environment, data file and iterations of the run', () => {
    const report = { collection: 'Col', exportedAt: '2026-12-14T00:00:00.000Z', iterations: 3, environment: 'Staging', dataFile: 'users.csv', results: [] } as RunReport;
    const doc = new DOMParser().parseFromString(toHtml(report), 'text/html');
    expect(doc.querySelector('body > p')!.textContent).toContain('Environment: Staging · Data file: users.csv · Iterations: 3');
    expect(JSON.parse(toJson(report))).toMatchObject({ environment: 'Staging', dataFile: 'users.csv', iterations: 3 });
  });

  it('[UX-K5] the report writes its time for a person', () => {
    const report = { collection: 'Col', exportedAt: '2026-12-14T00:00:00.000Z', iterations: 1, results: [] } as RunReport;
    const line = new DOMParser().parseFromString(toHtml(report), 'text/html').querySelector('body > p')!.textContent!;
    expect(line).not.toContain('2026-12-14T00:00:00.000Z');
    expect(line).toContain(new Date(report.exportedAt).toLocaleString());
  });
});

describe('KAFKA-WAIT: a wait in the run report, the pass rule and the command line', () => {
  const wait = (over = {}) => ({ name: 'Kafka message on orders', passed: true, wait: true, ...over });
  const failed = wait({ passed: false, error: 'No message arrived on orders within 10 s of the response.' });
  const unchecked = wait({ passed: false, skipped: true, error: 'The Kafka message was not checked. This works only in the desktop app.' });

  it('a wait alone does not make a failing status pass; a message that was not checked fails nothing', () => {
    expect(requestPassed(500, [wait()])).toBe(false);
    expect(requestPassed(200, [wait()])).toBe(true);
    expect(requestPassed(200, [failed])).toBe(false);
    expect(requestPassed(200, [unchecked])).toBe(true);
    expect(requestPassed(500, [unchecked])).toBe(false);
    // Script tests still decide about the status; the wait has to pass as well.
    expect(requestPassed(404, [{ name: 't', passed: true }, wait()])).toBe(true);
    expect(requestPassed(404, [{ name: 't', passed: true }, failed])).toBe(false);
  });

  it('a message not checked is <skipped> in JUnit and "Not checked" in HTML', () => {
    const report: RunReport = { collection: 'C', iterations: 1, startedAt: new Date().toISOString(), results: [
      { iteration: 0, requestName: 'Create', method: 'POST', status: 201, time: 5, passed: true, tests: [unchecked] } as any,
    ] } as any;
    expect(toJUnit(report)).toContain('<skipped');
    expect(toJUnit(report)).not.toContain('<failure');
    expect(toHtml(report)).toContain('Not checked');
  });

  it('the command line warns and reports it as skipped, without failing the run', async () => {
    const lines: string[] = [];
    const settings = { waitForMessage: { on: true, connectionId: '', topic: 'orders', any: true, conditions: [], seconds: '10' } };
    const request = { kind: 'request' as const, name: 'Create', method: 'GET', url: 'http://x.test', params: [], headers: [], auth: { type: 'none' } as any, body: { mode: 'none' }, preRequestScript: '', testScript: '', description: '', settings, examples: [] };
    const results = await runCollection({
      collection: { name: 'C', description: '', variables: [], auth: { type: 'none' } as any, preRequestScript: '', testScript: '', items: [request] },
      global: [], environment: [], profile: [], data: [], iterations: 1, delayMs: 0, bail: false,
      settings: { followRedirects: true, verifySsl: true, timeout: 0 },
    }, {
      send: async () => ({ status: 200, statusText: 'OK', headers: {}, body: '{}', size: 2, time: 0 } as any),
      createWorker: () => { throw new Error('no scripts'); },
      log: (_level: string, text: string) => { lines.push(text); },
      onResult: () => {},
    });
    expect(results[0]).toMatchObject({ passed: true, tests: [{ name: 'Kafka message on orders', skipped: true }] });
    expect(lines.join()).toContain('The Kafka message was not checked.');
  });
});
