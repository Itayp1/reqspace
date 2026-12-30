/**
 * Results of a collection run: the pass rules and the JSON, JUnit XML and HTML reports. Pure, shared by the
 * collection runner and the command-line runner. Reports carry the saved URL (with {{variables}}), never
 * resolved headers, bodies or auth: a row's `details` stay in the window.
 */
export interface RunTest {
  name: string; passed: boolean; error?: string;
  /** The wait for a Kafka message. `skipped`: it was not checked, so it neither passes nor fails. */
  wait?: boolean; skipped?: boolean;
}

export interface RunResult {
  requestId: string;
  name: string;
  method: string;
  url?: string;
  iteration?: number;
  status?: number;
  statusText?: string;
  time?: number;
  passed?: boolean;
  /** Network or preparation error: no response. */
  error?: string;
  tests?: RunTest[];
  /** The request went without its WS-Security header; `noteQuiet` when that is only information. */
  note?: string;
  noteQuiet?: boolean;
  /** Hosts a script of this request tried to call and the workspace's Script hosts list blocked. */
  blockedHosts?: string[];
  /** A received Kafka message: how long after the request was sent. */
  waitMs?: number;
  /** What was sent and received (runner row details). Kept in the window only: reports leave it out. */
  details?: RunDetails;
}

/** A runner row's details: the resolved request as sent and the response, bodies capped at RUN_BODY_CAP. */
export interface RunDetails {
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  requestBody?: string;
  responseHeaders?: Record<string, string | string[]>;
  responseBody?: string;
  /** Bytes of the whole response. */
  size?: number;
  /** The request body was cut at RUN_BODY_CAP; its whole length. */
  requestSize?: number;
  requestTruncated?: boolean;
  /** The response body was cut at RUN_BODY_CAP. */
  responseTruncated?: boolean;
}

/** Per row, so a long run keeps memory sane. */
export const RUN_BODY_CAP = 256 * 1024;

const sizeLabel = (n: number) => (n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`);

/** The note under a body the details cut at RUN_BODY_CAP. `size`: the whole body. */
export const truncatedNote = (size: number) => `Truncated: showing ${RUN_BODY_CAP / 1024} KB of ${sizeLabel(size)}`;

const fileLabel = (name?: string) => (name ? `[file ${name}]` : '[file]');

/** A body as the details keep it: text up to `cap` characters. Form data and files are named, not read. */
export function capBody(body: unknown, cap = RUN_BODY_CAP): { text: string; truncated: boolean; size?: number } {
  let text: string;
  if (body === undefined || body === null) text = '';
  else if (typeof body === 'string') text = body;
  else if ((body as any)._isFormData) text = ((body as any).items || []).map((i: any) => `${i.key}: ${i.type === 'file' ? fileLabel(i.filename || i.name) : i.value ?? ''}`).join('\n');
  else if ((body as any)._isBinary) text = fileLabel((body as any).filename);
  else text = JSON.stringify(body);
  return text.length > cap ? { text: text.slice(0, cap), truncated: true, size: text.length } : { text, truncated: false };
}

export interface RunReport {
  collection: string;
  exportedAt: string;
  /** The setup of the run the results come from (the runner keeps the last run's). */
  environment?: string;
  dataFile?: string;
  iterations: number;
  results: RunResult[];
}

export type ReportKind = 'html' | 'junit' | 'json';

/** The sandbox reports a script that did not finish under this test name. */
export const SCRIPT_ERROR_TEST = 'Script execution';

/**
 * A request passes when all its tests pass; with none, when the status is 2xx or 3xx.
 * A failing pre-request test or script fails it either way.
 */
export function requestPassed(status: number, tests: RunTest[], preRequestTests: RunTest[] = []): boolean {
  if (!preRequestTests.every((t) => t.passed)) return false;
  // A wait for a message is not a script test: it never switches the status check off.
  if (!tests.every((t) => !t.wait || t.skipped || t.passed)) return false;
  const scripted = tests.filter((t) => !t.wait);
  return scripted.length ? scripted.every((t) => t.passed) : status >= 200 && status < 400;
}

/** Why a request got no answer: the browser's bare "Failed to fetch" becomes "Could not connect to <host>". */
export function connectionError(err: { message?: string }, url: string): string {
  const message = err?.message || 'The request got no answer';
  if (!/^(failed to fetch|network ?error|fetch failed|load failed)$/i.test(message.trim())) return message;
  try { return `Could not connect to ${new URL(url).host}`; } catch { return message; }
}

/** The loop index after setNextRequest: one before the named (or id'd) request, or `i` when there is none. */
export function jumpIndex(list: { name?: string; _id?: string }[], i: number, next: string | undefined): number {
  if (typeof next !== 'string') return i;
  const target = list.findIndex((r) => r.name === next || r._id === next);
  return target === -1 ? i : target - 1;
}

/** The rows Rerun failed runs again: those that ran and failed (not the ones a stop left unrun). */
export function failedRows(results: RunResult[]): number[] {
  return results.flatMap((r, i) => (r.status !== undefined && r.passed === false ? [i] : []));
}

/** A shell word: as it is when safe, otherwise in single quotes. */
const arg = (s: string) => (/^[\w./=-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** The CI variable a secret comes from: `api-key` -> `$API_KEY`. */
export const ciVariable = (key: string) => key.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^(?=\d)/, '_').toUpperCase() || 'SECRET';

/** The file the collection Export downloads (exportFiles.ts), which the commands below name. */
export const collectionExportName = (name: string) => `${name.replace(/\s+/g, '_')}.reqSpace_collection.json`;

export interface CliOptions {
  /** The exported collection file the command runs (default collection.json). */
  collectionFile?: string;
  environment?: boolean; globals?: boolean; dataFile?: string; iterations?: number; bail?: boolean;
  /** The environment file `-e` reads (default environment.json), e.g. `dev.postman_environment.json`. */
  environmentFile?: string;
  /** Secret variables of the environment / Globals: their values come from the CI's secrets, not from the file. */
  secrets?: { environment?: string[]; globals?: string[] };
}

/**
 * The runner's "Run in CI" command for Newman, Postman's own command-line runner: the exported collection,
 * environment and Globals are Postman files, so Newman runs them as they are.
 */
export function newmanCommand(o: CliOptions): string {
  const secret = (flag: string, key: string) => `${flag} ${arg(`${key}=`)}"$${ciVariable(key)}"`;
  return [
    `npx newman run ${arg(o.collectionFile || 'collection.json')}`,
    o.environment && `-e ${arg(o.environmentFile || 'environment.json')}`,
    o.globals && '-g globals.json',
    o.dataFile && `-d ${arg(o.dataFile)}`,
    (o.iterations || 1) > 1 && `-n ${o.iterations}`,
    o.bail && '--bail',
    ...(o.secrets?.environment ?? []).map((k) => secret('--env-var', k)),
    ...(o.secrets?.globals ?? []).map((k) => secret('--global-var', k)),
    '-r cli,junit --reporter-junit-export results.xml',
  ].filter(Boolean).join(' ');
}

/** What a script can call here but not under Newman (the Postman sandbox). */
const REQSPACE_SCRIPT_APIS: Array<[RegExp, string]> = [
  [/(?<![\w$.])(?:app\.)?use\s*\(/, 'use() middleware'],
  [/(?<![\w$.])axios\b/, 'axios'],
  [/(?<![\w$.])fetch\s*\(/, 'fetch()'],
  [/(?<![\w$.])reqSpace\./, 'reqSpace.setNextRequest'],
  [/(?<![\w$.])req\.(?:headers|variables)\b/, 'req.headers / req.variables'],
  [/(?<![\w$.])xpath\s*\(/, 'xpath()'],
  [/\bpm\.require\s*\(/, 'pm.require() (write require())'],
];

interface CliRequest {
  name?: string; url?: string; params?: unknown; headers?: unknown; body?: any; auth?: unknown;
  preRequestScript?: string; testScript?: string; settings?: { connection?: unknown } | null;
}

/** Why a script will not run under Newman, or []. */
export function reqSpaceOnlyScript(script: string | undefined): string[] {
  return script ? REQSPACE_SCRIPT_APIS.filter(([re]) => re.test(script)).map(([, what]) => `script uses ${what}`) : [];
}

/**
 * The requests that use what only reqSpace has, so they will not run under Newman as exported, with the reasons.
 * `fileVariables`: the keys of the run's file variables (their bytes never travel in the exported files).
 */
export function newmanGaps(requests: CliRequest[], fileVariables: string[] = []): Array<{ name: string; reasons: string[] }> {
  return requests.flatMap((r) => {
    const reasons: string[] = [];
    if (r.settings?.connection) reasons.push('a WebSocket / Socket.IO / SSE connection');
    if (r.body?.mode === 'form-data' && (r.body.formData ?? []).some((f: any) => f?.type === 'file' && f.enabled !== false)) reasons.push('a file field');
    if (r.body?.mode === 'binary') reasons.push('a file body');
    const text = JSON.stringify([r.url, r.params, r.headers, r.body, r.auth]);
    if (/\{\{temp\./.test(text)) reasons.push('a temporary file ({{temp.…}})');
    for (const key of fileVariables) if (text.includes(`{{${key}}}`)) reasons.push(`the file variable {{${key}}}`);
    reasons.push(...reqSpaceOnlyScript(`${r.preRequestScript ?? ''}\n${r.testScript ?? ''}`));
    return reasons.length ? [{ name: r.name || r.url || 'Request', reasons: [...new Set(reasons)] }] : [];
  });
}

/**
 * Requests without a pm.test: the runner fails them on a 4xx/5xx status, but Newman only fails a failed test
 * and exits 0 for them. `inherited` is script text (collection) whose tests count for every request.
 */
export function newmanUntested(requests: CliRequest[], inherited = ''): string[] {
  if (/pm\.test\s*\(/.test(inherited)) return [];
  return requests.filter((r) => !/pm\.test\s*\(/.test(r.testScript ?? '')).map((r) => r.name || r.url || 'Request');
}

/** The runner's "Run in CI" command for its current settings: the Docker image of `version` runs the exported files. */
export function runnerCommand(version: string, o: { collectionFile?: string; environment?: boolean; environmentFile?: string; globals?: boolean; dataFile?: string; iterations?: number; bail?: boolean }): string {
  return [
    `docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/work" -w /work itayp/reqspace:${version} reqspace run ${arg(o.collectionFile || 'collection.json')}`,
    o.environment && `-e ${arg(o.environmentFile || 'environment.json')}`,
    o.globals && '-g globals.json',
    o.dataFile && `-d ${arg(o.dataFile)}`,
    (o.iterations || 1) > 1 && `-n ${o.iterations}`,
    o.bail && '--bail',
    '--reporter junit --out results.xml',
  ].filter(Boolean).join(' ');
}

export function reportFileName(collection: string, kind: ReportKind): string {
  const base = collection.replace(/[^\p{L}\p{N}._-]+/gu, '_') || 'collection';
  return base + { html: '-run-report.html', junit: '-run-junit.xml', json: '-run-results.json' }[kind];
}

/** Escaping for text and attribute values, XML and HTML alike. Characters XML 1.0 forbids are dropped. */
function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/[^\t\n\r\x20-퟿-�\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/[&<>"'\r]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '\r': '&#13;' }[c]!));
}
/** In an attribute, line breaks and tabs would otherwise be read back as spaces. */
const attr = (value: unknown) => esc(value).replace(/\n/g, '&#10;').replace(/\t/g, '&#9;');

const notRun = (r: RunResult) => r.status === undefined;
const seconds = (ms = 0) => (ms / 1000).toFixed(3);

export function toJson(report: RunReport): string {
  return JSON.stringify(report, (key, value) => (key === 'details' ? undefined : value), 2);
}

export function toJUnit(report: RunReport): string {
  const total = { tests: 0, failures: 0, errors: 0, skipped: 0 };
  const suites = report.results.map((r) => {
    const count = { tests: 0, failures: 0, errors: 0, skipped: 0 };
    const cases: string[] = [];
    const add = (name: string, outcome?: 'failure' | 'error' | 'skipped', message?: string) => {
      count.tests++;
      if (outcome) count[outcome === 'skipped' ? 'skipped' : outcome === 'error' ? 'errors' : 'failures']++;
      const child = !outcome ? '' : outcome === 'skipped' ? '<skipped/>' : `<${outcome} message="${attr(message)}"/>`;
      // The request's time sits on its first test case, so a tool that adds them up gets the real total.
      const open = `    <testcase name="${attr(name)}" classname="${attr(r.name)}" time="${seconds(cases.length ? 0 : r.time)}"`;
      cases.push(child ? `${open}>${child}</testcase>` : `${open}/>`);
    };
    if (notRun(r)) add('Not run', 'skipped');
    else {
      for (const t of r.tests || []) add(t.name, t.skipped ? 'skipped' : t.passed ? undefined : t.name === SCRIPT_ERROR_TEST ? 'error' : 'failure', t.error || 'Test failed');
      if (r.error !== undefined) add('Request', 'error', r.error);
      else if (!r.tests?.some((t) => !t.wait)) add('HTTP status is 2xx or 3xx', (r.status ?? 0) >= 200 && (r.status ?? 0) < 400 ? undefined : 'failure', `HTTP status ${r.status}`);
    }
    for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += count[k];
    const counts = `tests="${count.tests}" failures="${count.failures}" errors="${count.errors}" skipped="${count.skipped}"`;
    return `  <testsuite name="${attr(r.name)}" ${counts} time="${seconds(r.time)}">\n${cases.join('\n')}\n  </testsuite>`;
  });
  const time = seconds(report.results.reduce((sum, r) => sum + (r.time || 0), 0));
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="${attr(report.collection)}" tests="${total.tests}" failures="${total.failures}" errors="${total.errors}" skipped="${total.skipped}" time="${time}">`,
    ...suites,
    '</testsuites>',
    '',
  ].join('\n');
}

export function toHtml(report: RunReport): string {
  const outcome = (r: RunResult) => (notRun(r) ? 'Not run' : r.passed ? 'Passed' : 'Failed');
  const rank = { Failed: 0, Passed: 1, 'Not run': 2 };
  const count = (o: string) => report.results.filter((r) => outcome(r) === o).length;
  const total = report.results.reduce((sum, r) => sum + (r.time || 0), 0);
  const rows = [...report.results].sort((a, b) => rank[outcome(a)] - rank[outcome(b)]).map((r) => {
    const details = [
      ...(r.tests || []).map((t) => `<li class="${t.skipped ? '' : t.passed ? 'ok' : 'bad'}">${t.skipped ? 'Not checked' : t.passed ? 'Passed' : 'Failed'}: <bdi>${esc(t.name)}</bdi>${t.error ? ` <span class="msg">${esc(t.error)}</span>` : ''}</li>`),
      ...(r.error !== undefined ? [`<li class="bad">Error: <span class="msg">${esc(r.error)}</span></li>`] : []),
    ].join('');
    return `<tr><td><b>${esc(r.method)}</b> <bdi>${esc(r.name)}</bdi><div class="url" dir="ltr">${esc(r.url)}</div>${details ? `<ul>${details}</ul>` : ''}</td>`
      + `<td>${notRun(r) || r.error !== undefined ? '-' : esc(r.status)}</td><td>${notRun(r) ? '-' : `${esc(r.time || 0)} ms`}</td>`
      + `<td class="${outcome(r) === 'Failed' ? 'bad' : outcome(r) === 'Passed' ? 'ok' : ''}">${outcome(r)}</td></tr>`;
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Run report: ${esc(report.collection)}</title>
<style>
:root{color-scheme:light dark}
body{font:14px/1.5 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem}
h1{font-size:1.3rem}
.chips span{display:inline-block;border:1px solid #8886;border-radius:1rem;padding:0 .7rem;margin-right:.4rem}
table{border-collapse:collapse;width:100%;margin-top:1rem}
th,td{border-bottom:1px solid #8884;padding:.4rem;text-align:left;vertical-align:top}
.url,.msg{opacity:.7;overflow-wrap:anywhere;white-space:pre-wrap}
ul{margin:.3rem 0 0;padding-left:1.2rem}
.ok{color:#15803d}.bad{color:#dc2626}
</style>
</head>
<body>
<h1>Run report: <bdi>${esc(report.collection)}</bdi></h1>
<p>${esc(new Date(report.exportedAt).toLocaleString())}${report.environment ? ` · Environment: ${esc(report.environment)}` : ''}${report.dataFile ? ` · Data file: ${esc(report.dataFile)}` : ''} · Iterations: ${esc(report.iterations)} · Total time: ${total} ms</p>
<p class="chips"><span class="bad">${count('Failed')} failed</span><span class="ok">${count('Passed')} passed</span><span>${count('Not run')} not run</span></p>
<table>
<thead><tr><th>Request</th><th>Status</th><th>Time</th><th>Result</th></tr></thead>
<tbody>
${rows.join('\n')}
</tbody>
</table>
</body>
</html>
`;
}

export function formatReport(report: RunReport, kind: ReportKind): string {
  return kind === 'html' ? toHtml(report) : kind === 'junit' ? toJUnit(report) : toJson(report);
}

/**
 * EXPLORE-R2-RUN-ORDER: requests in the order the sidebar shows them: in each container its folders first (depth-first),
 * then its requests, each by its own `order`. (`order` counts within one folder, so a flat sort mixed the folders.)
 */
export function inTreeOrder<R extends { folderId?: string | null; order?: number }>(
  requests: R[], folders: { _id: string; parentFolderId?: string | null; order?: number }[],
): R[] {
  const byOrder = (a: { order?: number }, b: { order?: number }) => (a.order ?? 0) - (b.order ?? 0);
  const known = new Set(folders.map(f => f._id));
  const out: R[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null) => {
    if (parent && seen.has(parent)) return;
    if (parent) seen.add(parent);
    for (const f of folders.filter(f => (f.parentFolderId ?? null) === parent).sort(byOrder)) walk(f._id);
    out.push(...requests.filter(r => (r.folderId && known.has(r.folderId) ? r.folderId : null) === parent).sort(byOrder));
  };
  walk(null);
  return out;
}
