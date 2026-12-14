import { describe, it, expect } from 'vitest';
import { compareVersions, listedVersions, parseChangelog, unseenVersions, whatsNewOnOpen } from '../../utils/changelog';
import { looksImportable } from '../../utils/importable';
import { parseCsv } from '../../utils/dataFile';
import { capBody, failedRows, jumpIndex, reportFileName, toJson, requestPassed, toHtml, toJUnit, inTreeOrder, truncatedNote, runnerCommand, type RunReport } from '../../utils/runReport';
import { runCollection } from '../../cli/run';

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
      { requestId: '4', name: 'broken script', method: 'GET', status: 200, time: 5, passed: false, tests: [{ name: 'Script Execution', passed: false, error: 'x is not defined' }] },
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
      'down|Request|error', 'broken script|Script Execution|error', 'no tests, 401|HTTP status is 2xx or 3xx|failure', 'later|Not run|skipped',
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
    expect([requestPassed(500, []), requestPassed(500, [{ name: 't', passed: true }]), requestPassed(200, [], [{ name: 'Script Execution', passed: false }])]).toEqual([false, true, false]);
    const list = [{ name: 'a', _id: '1' }, { name: 'b', _id: '2' }];
    expect([jumpIndex(list, 0, 'b'), jumpIndex(list, 1, '1'), jumpIndex(list, 1, 'nope'), jumpIndex(list, 1, undefined)]).toEqual([0, -1, 1, 1]);
  });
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
