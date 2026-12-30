/** reqspace: run a collection without the browser. Usage and flags: docs site, command-line-runner page. */
import { normalizeScriptHost } from '../utils/scriptHosts';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
// @ts-expect-error CommonJS module shared with the Electron main process
import httpRequest from '../../../electron/httpRequest.js';
import { parsePostmanCollection, type ParsedCollection } from '../../../server/src/utils/postmanCollection';
import type { TransportRequest } from '../transport/types';
import { prepareUrl } from '../transport/url';
import { MAX_ITERATIONS, parseDataFile } from '../utils/dataFile';
import { formatReport, reportFileName, type ReportKind, type RunResult } from '../utils/runReport';
import { runCollection } from './run';
import { sandboxFactory } from './sandbox';

const USAGE = `Usage:
  reqspace run <collection.json> [options]
  reqspace run --server <url> --collection <name|id> [--workspace <name|id>] [options]

  -e, --environment <file>   environment file (with --server: also an environment name or id)
  -g, --globals <file>       globals file
      --env-var <name=value> set an environment variable (repeatable)
  -d, --data <file>          iteration data, .json or .csv
  -n, --iterations <n>       1-${MAX_ITERATIONS} (default: the number of data rows, else 1)
      --delay <ms>           pause between requests
      --timeout <ms>         per request (default: none)
  -k, --insecure             do not verify TLS certificates
  -r, --reporter <kind>      junit, html or json (repeatable)
  -o, --out <file>           report file, one per --reporter, in the same order
      --bail                 stop at the first failed request (the rest are not run)
      --allow-host <host>    a host scripts may call (repeatable; host, host:port or *.domain). Scripts cannot call any other host
      --server <url>         reqSpace server to read the collection from
      --token <token>        access token (better: the REQSPACE_TOKEN environment variable)
  -h, --help

Exit code: 0 every request passed, 1 a request failed, 2 the run could not start.`;

/** Terminal control characters in names, messages and script output are not passed to the terminal. */
const clean = (text: unknown) => String(text ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');

const readJson = (file: string) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch (e: any) {
    throw new Error(`Cannot read ${file}: ${e.message}`);
  }
};

/** A Postman / reqSpace environment or globals file as variable rows. */
function variableFile(file: string): any[] {
  const values = readJson(file)?.values;
  if (!Array.isArray(values)) throw new Error(`${file} is not an environment file: it has no "values" list`);
  // An export with Include files carries the bytes: they go to the cache the file parts are read from.
  for (const [sha, entry] of Object.entries<any>(readJson(file)?._reqSpace_files || {})) {
    const data = Buffer.from(String(entry?.data ?? ''), 'base64');
    if (/^[0-9a-f]{64}$/.test(sha) && createHash('sha256').update(data).digest('hex') === sha) { mkdirSync(FILE_CACHE, { recursive: true }); writeFileSync(join(FILE_CACHE, sha), data); }
  }
  return values.filter((v) => v?.key).map((v) => {
    if (v.type === 'file' && v.file) return { key: String(v.key), type: 'file', enabled: v.enabled !== false, file: v.file };
    const value = String(v.value ?? '');
    return { key: String(v.key), initialValue: value, currentValue: value, enabled: v.enabled !== false, isSecret: v.type === 'secret' };
  });
}

/** The files of file variables, by sha256: only these paths may be read into a request. */
const FILE_CACHE = join(tmpdir(), 'reqspace-cli');
const cached = (path: unknown) => typeof path === 'string' && dirname(path) === FILE_CACHE && /^[0-9a-f]{64}$/.test(path.slice(FILE_CACHE.length + 1)) && existsSync(path);

function send(request: TransportRequest) {
  // The transport reads a file part from its path on disk. A command-line run has no files of its own, so a
  // body naming one was put together by a script.
  const body = request.body as any;
  // The one exception: a file variable's file in the cache, put there by this run.
  if ((body?._isBinary && !cached(body.filePath)) || (body?._isFormData && body.items?.some((item: any) => item?.type !== 'text' && !cached(item?.filePath)))) {
    return Promise.reject(new Error('Files cannot be sent from the command line'));
  }
  const { url, headers } = prepareUrl(request);
  return httpRequest.sendRequest({ ...request, url, headers }, {});
}

async function fromServer(server: string, token: string, wanted: { collection: string; workspace?: string; environment?: string }, verifySsl: boolean) {
  const base = server.replace(/\/+$/, '');
  const get = async (path: string) => {
    const res = await send({ method: 'GET', url: base + path, headers: { Authorization: `Bearer ${token}` }, verifySsl, timeout: 30_000 });
    let data: any;
    try { data = JSON.parse(res.body); } catch { throw new Error(`${base}${path} answered ${res.status} without JSON; is --server the address of a reqSpace server?`); }
    if (res.status >= 400) throw new Error(`Server answered ${res.status} for ${path}: ${data.message || data.error || res.statusText}`);
    return data;
  };
  const id = (o: any) => String(o._id ?? o.id);
  const matches = (o: any, text: string) => id(o) === text || o.name === text;
  const list = (data: any, key: string): any[] => (Array.isArray(data) ? data : data[key] || []);
  const only = (found: any[], what: string, text: string, hint = 'use its id') => {
    if (found.length === 1) return found[0];
    throw new Error(found.length ? `More than one ${what} is named "${text}": ${hint}` : `No ${what} "${text}" for this token`);
  };

  let workspaces = list(await get('/api/workspaces'), 'workspaces');
  if (wanted.workspace) workspaces = [only(workspaces.filter((w) => matches(w, wanted.workspace!)), 'workspace', wanted.workspace)];
  const found: any[] = [];
  for (const w of workspaces) {
    for (const c of list(await get(`/api/workspaces/${id(w)}/collections`), 'collections')) {
      if (matches(c, wanted.collection)) found.push({ ...c, workspace: id(w) });
    }
  }
  const collection = only(found, 'collection', wanted.collection, 'add --workspace or use its id');
  const exported = await get(`/api/collections/${id(collection)}/export?includeSecrets=true`);
  let environment: any[] = [];
  if (wanted.environment) {
    const all = list(await get(`/api/workspaces/${collection.workspace}/environments`), 'environments');
    environment = only(all.filter((e) => matches(e, wanted.environment!)), 'environment', wanted.environment).variables || [];
  }
  return {
    exported,
    files: { base, token, workspace: String(collection.workspace) },
    environment,
    global: (await get(`/api/workspaces/${collection.workspace}/global-environment`)).variables || [],
    profile: (await get('/api/user-profile-variables')).variables || [],
  };
}

const KINDS: Record<string, ReportKind> = { junit: 'junit', xml: 'junit', html: 'html', json: 'json' };

function printResult(r: RunResult) {
  console.log(`  ${r.passed ? 'PASS' : 'FAIL'}  ${clean(r.method).padEnd(6)} ${clean(r.name)}  ${r.error !== undefined ? 'error' : r.status}  ${r.time} ms`);
  for (const t of r.tests || []) console.log(`        ${t.skipped ? 'skip' : t.passed ? 'ok  ' : 'FAIL'}  ${clean(t.name)}${t.error ? `: ${clean(t.error)}` : ''}`);
  if (r.error !== undefined) console.log(`        FAIL  ${clean(r.error)}`);
  if (r.note) console.log(`        note  ${clean(r.note)}`);
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      environment: { type: 'string', short: 'e' }, globals: { type: 'string', short: 'g' }, 'env-var': { type: 'string', multiple: true },
      data: { type: 'string', short: 'd' }, iterations: { type: 'string', short: 'n' }, delay: { type: 'string' }, timeout: { type: 'string' },
      insecure: { type: 'boolean', short: 'k' }, reporter: { type: 'string', short: 'r', multiple: true }, out: { type: 'string', short: 'o', multiple: true },
      server: { type: 'string' }, token: { type: 'string' }, collection: { type: 'string' }, workspace: { type: 'string' },
      'allow-host': { type: 'string', multiple: true }, bail: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) { console.log(USAGE); return 0; }
  const [command, file, ...extra] = positionals;
  if (command !== 'run' || extra.length || (file ? values.server : !values.server || !values.collection)) throw new Error(USAGE);

  const number = (name: 'iterations' | 'delay' | 'timeout', fallback: number) => {
    const text = values[name];
    if (text === undefined) return fallback;
    if (!/^\d+$/.test(text)) throw new Error(`--${name} must be a whole number`);
    return Number(text);
  };
  const verifySsl = !values.insecure;

  // Report arguments are checked before anything is sent.
  const reporters = values.reporter || [];
  const outs = values.out || [];
  const reports = Array.from({ length: Math.max(reporters.length, outs.length) }, (_, i) => {
    const name = reporters[i] ?? outs[i].split('.').pop()!;
    const kind = KINDS[name.toLowerCase()];
    if (!kind) throw new Error(`Unknown reporter "${name}": use junit, html or json`);
    return { kind, out: outs[i] };
  });

  let environment: any[] = [];
  let global: any[] = [];
  let remoteFiles: { base: string; token: string; workspace: string } | undefined;
  let profile: any[] = [];
  let parsed: ParsedCollection;
  const envFile = values.environment && (!values.server || (values.environment.endsWith('.json') && existsSync(values.environment)));
  if (values.server) {
    const token = values.token || process.env.REQSPACE_TOKEN;
    if (!token) throw new Error('An access token is needed: set REQSPACE_TOKEN (Settings > Access tokens)');
    const remote = await fromServer(values.server, token, { collection: values.collection!, workspace: values.workspace, environment: envFile ? undefined : values.environment }, verifySsl);
    ({ environment, global, profile } = remote);
    remoteFiles = remote.files;
    parsed = parsePostmanCollection(remote.exported);
    if (JSON.stringify(remote.exported).includes('"STRIPPED"')) console.warn('Warning: this token has view-only access, so secrets were left out of the collection.');
  } else {
    parsed = parsePostmanCollection(readJson(file));
  }
  if (envFile) environment = variableFile(values.environment!);
  if (values.globals) global = variableFile(values.globals);
  for (const pair of values['env-var'] || []) {
    const at = pair.indexOf('=');
    if (at <= 0) throw new Error('--env-var takes name=value');
    const key = pair.slice(0, at);
    const value = pair.slice(at + 1);
    environment = [...environment.filter((v) => v.key !== key), { key, initialValue: value, currentValue: value, enabled: true }];
  }

  const data = values.data ? parseDataFile(values.data, readFileSync(values.data, 'utf8')) : [];
  const iterations = number('iterations', data.length || 1);
  if (iterations < 1 || iterations > MAX_ITERATIONS) throw new Error(`--iterations must be 1-${MAX_ITERATIONS}`);

  // A script that got out of its sandbox could otherwise signal this process to open the Node inspector.
  process.on('SIGUSR1', () => {});

  console.log(`reqSpace: ${clean(parsed.name)}\n`);
  const results = await runCollection({
    collection: parsed, environment, global, profile, data, iterations,
    delayMs: number('delay', 0),
    settings: { followRedirects: true, verifySsl, timeout: number('timeout', 0) },
    bail: !!values.bail,
    allowedHosts: (values['allow-host'] ?? []).map((h) => { const n = normalizeScriptHost(h); if ('error' in n) throw new Error(`--allow-host ${h}: ${n.error}`); return n.host; }),
  }, {
    send,
    createWorker: sandboxFactory(dirname(fileURLToPath(import.meta.url))),
    log: (level, message) => console.log(`        [${level}] ${clean(message)}`),
    onResult: printResult,
    readFile: (path) => readFileSync(path),
    // From the environment file (already in the cache) or, with --server, fetched once per file.
    filePath: async (file) => {
      const sha = String(file.sha256 || '');
      if (!/^[0-9a-f]{64}$/.test(sha)) return null;
      const path = join(FILE_CACHE, sha);
      if (existsSync(path) && createHash('sha256').update(readFileSync(path)).digest('hex') === sha) return path;
      if (!remoteFiles) return null;
      const res = await fetch(`${remoteFiles.base}/api/workspaces/${remoteFiles.workspace}/files/${sha}`, { headers: { Authorization: `Bearer ${remoteFiles.token}` } }).catch(() => null);
      if (!res?.ok) return null;
      const data = Buffer.from(await res.arrayBuffer());
      if (createHash('sha256').update(data).digest('hex') !== sha) return null;
      mkdirSync(FILE_CACHE, { recursive: true });
      writeFileSync(path, data);
      return path;
    },
  });
  if (!results.length) throw new Error('The collection has no requests');

  const passed = results.filter((r) => r.passed === true).length;
  const failed = results.filter((r) => r.passed === false).length;
  const time = results.reduce((sum, r) => sum + (r.time || 0), 0);
  console.log(`\n${results.length} requests: ${passed} passed, ${failed} failed, ${results.length - passed - failed} not run (${time} ms)`);
  const unchecked = results.filter((r) => r.tests?.some((t) => t.wait && t.skipped)).length;
  if (unchecked) console.log(`${unchecked} Kafka ${unchecked === 1 ? 'message was' : 'messages were'} not checked. They are checked only in the desktop app.`);

  const report = { collection: parsed.name, exportedAt: new Date().toISOString(), iterations, results };
  for (const { kind, out } of reports) {
    const target = out || reportFileName(parsed.name, kind);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, formatReport(report, kind));
    console.log(`Report written: ${clean(target)}`);
  }
  return failed ? 1 : 0;
}

// Anything that ends the process early is not a green build.
process.exitCode = 2;
main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (e) => { console.error(clean(e.message)); process.exitCode = 2; },
);
