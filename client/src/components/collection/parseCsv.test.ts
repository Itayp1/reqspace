import { describe, it, expect } from 'vitest';
import { parseCsv } from './CollectionRunnerModal';
import { jumpIndex, reportFileName, requestPassed, toHtml, toJUnit, type RunReport } from '../../utils/runReport';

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
