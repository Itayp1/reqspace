// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { BrowserTransport, getBrowserTransportWarnings } from './browser';
import { normalizeRequestUrl } from './url';
// @ts-expect-error CommonJS module shared with the Electron main process
import httpRequest from '../../../electron/httpRequest.js';
// @ts-expect-error plain CommonJS module of the desktop app
import guards from '../../../electron/guards.js';
// @ts-expect-error plain CommonJS module of the desktop app
import startScreen from '../../../electron/startScreen.js';

const { hostnameMatches, findClientCertificate, bypassProxy } = httpRequest;

describe('client certificate hostname matching (P4.3)', () => {
  it('matches exact hostnames case-insensitively', () => {
    expect(hostnameMatches('api.example.com', 'API.example.com')).toBe(true);
    expect(hostnameMatches('api.example.com', 'other.example.com')).toBe(false);
  });
  it('wildcard matches subdomains but not the bare domain', () => {
    expect(hostnameMatches('*.example.com', 'api.example.com')).toBe(true);
    expect(hostnameMatches('*.example.com', 'a.b.example.com')).toBe(true);
    expect(hostnameMatches('*.example.com', 'example.com')).toBe(false);
    expect(hostnameMatches('*.example.com', 'evilexample.com')).toBe(false);
  });
  it('prefers exact over wildcard and returns undefined when nothing matches', () => {
    const certs = [{ hostname: '*.example.com', cert: 'W' }, { hostname: 'api.example.com', cert: 'E' }];
    expect(findClientCertificate(certs, 'api.example.com').cert).toBe('E');
    expect(findClientCertificate(certs, 'x.example.com').cert).toBe('W');
    expect(findClientCertificate(certs, 'example.com')).toBeUndefined();
    expect(findClientCertificate(undefined, 'a')).toBeUndefined();
  });
  it('honours the no-proxy list', () => {
    expect(bypassProxy('127.0.0.1, .corp.com', '127.0.0.1')).toBe(true);
    expect(bypassProxy('.corp.com', 'a.corp.com')).toBe(true);
    expect(bypassProxy('.corp.com', 'other.com')).toBe(false);
  });
});

describe('wildcard vs IP literals', () => {
  it('never matches an IP address', () => {
    expect(hostnameMatches('*.0.0.1', '127.0.0.1')).toBe(false);
  });
});

describe('response size cap (maxBytes)', () => {
  const { sendRequest } = httpRequest;
  const serve = (handler: (res: any) => void) => new Promise<{ srv: any; url: string }>((resolve) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const srv = require('http').createServer((_q: any, res: any) => handler(res));
    srv.listen(0, '127.0.0.1', () => resolve({ srv, url: `http://127.0.0.1:${srv.address().port}/` }));
  });

  it('returns a small body normally', async () => {
    const { srv, url } = await serve((res) => res.end('hello'));
    const r = await sendRequest({ url }, { maxBytes: 1000 });
    srv.close();
    expect(r.body).toBe('hello');
    expect(r.oversized).toBeUndefined();
  });

  it('decodes a UTF-16 body by its BOM (LE and BE), e.g. a WSDL saved as Unicode', async () => {
    const text = '<?xml version="1.0" encoding="UTF-16"?><x>Grün</x>';
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    const be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(Buffer.from(text, 'utf16le')).swap16()]);
    for (const body of [le, be]) {
      const { srv, url } = await serve((res) => { res.setHeader('content-type', 'text/xml'); res.end(body); });
      const r = await sendRequest({ url }, {});
      srv.close();
      expect(r.body).toBe(text);
    }
  });

  it('stops buffering past the cap and leaves the rest of the stream readable', async () => {
    const { srv, url } = await serve(async (res) => {
      for (let i = 0; i < 3; i++) { res.write(Buffer.alloc(600, 'a')); await new Promise((r) => setTimeout(r, 50)); } // separate TCP chunks
      res.end();
    });
    const r = await sendRequest({ url }, { maxBytes: 1000 });
    expect(r.body).toBe('');
    expect(r.oversized.sizeKnown).toBe(false);
    const buffered = r.oversized.chunks.reduce((n: number, c: Buffer) => n + c.length, 0);
    expect(buffered).toBe(1200);
    let rest = 0;
    await new Promise<void>((done) => { r.oversized.res.on('data', (c: Buffer) => { rest += c.length; }); r.oversized.res.on('end', done); r.oversized.res.resume(); });
    srv.close();
    expect(buffered + rest).toBe(1800);
  });

  it('does not read anything when Content-Length is already over the cap', async () => {
    const { srv, url } = await serve((res) => { res.writeHead(200, { 'content-length': '5000' }); res.flushHeaders(); });
    const r = await sendRequest({ url }, { maxBytes: 1000 });
    expect(r.body).toBe('');
    expect(r.size).toBe(5000);
    expect(r.oversized).toMatchObject({ sizeKnown: true, chunks: [] });
    r.oversized.res.destroy();
    srv.closeAllConnections();
    srv.close();
  });
});

describe('browser form-data Content-Type (FORMDATA-NATIVE)', () => {
  it('drops a manual Content-Type, which would carry no boundary (runner, load test, share page keep it)', async () => {
    const types: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const srv = require('http').createServer((q: any, res: any) => { types.push(q.headers['content-type']); q.resume(); q.on('end', () => res.end()); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    await new BrowserTransport().send({
      method: 'POST', url: `http://127.0.0.1:${srv.address().port}/`,
      headers: { 'content-type': 'multipart/form-data' },
      body: { _isFormData: true, items: [{ type: 'text', key: 'a', value: '1' }] },
    });
    srv.close();
    expect(types[0]).toMatch(/^multipart\/form-data; boundary=/);
  });
});

describe('file bodies (FILE-ATTACH)', () => {
  const { sendRequest } = httpRequest;
  async function echo() {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const srv = require('http').createServer((q: any, res: any) => {
      const chunks: any[] = [];
      q.on('data', (c: any) => chunks.push(c));
      q.on('end', () => { got.push({ headers: q.headers, body: Buffer.concat(chunks) }); res.end(); });
    });
    const got: any[] = [];
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    return { got, url: `http://127.0.0.1:${srv.address().port}/`, close: () => srv.close() };
  }

  it('browser: the Blob is the whole binary body', async () => {
    const s = await echo();
    await new BrowserTransport().send({ method: 'POST', url: s.url, headers: { 'Content-Type': 'text/csv' }, body: { _isBinary: true, blob: new Blob(['a,b']), filename: 'a.csv' } });
    s.close();
    expect(s.got[0].body.toString()).toBe('a,b');
    expect(s.got[0].headers['content-type']).toBe('text/csv');
  });

  it('desktop: streams a picked file from its path, with an exact Content-Length, as binary and as a form-data part', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs'), path = require('path').join(require('os').tmpdir(), `reqspace-file-${Date.now()}`);
    const data = Buffer.alloc(3 * 1024 * 1024, 7);
    fs.writeFileSync(path, data);
    const s = await echo();
    try {
      await sendRequest({ method: 'POST', url: s.url, headers: {}, body: { _isBinary: true, filePath: path } });
      await sendRequest({ method: 'POST', url: s.url, headers: {}, body: { _isFormData: true, items: [{ type: 'file', key: 'f', filename: 'x.bin', filePath: path }] } });
    } finally { s.close(); fs.unlinkSync(path); }
    expect(s.got[0].body.equals(data)).toBe(true);
    expect(s.got[0].headers['content-length']).toBe(String(data.length));
    const form = await new Response(new Uint8Array(s.got[1].body), { headers: { 'content-type': s.got[1].headers['content-type'] } }).formData();
    expect(Buffer.from(await (form.get('f') as File).arrayBuffer()).equals(data)).toBe(true);
    expect(s.got[1].headers['content-length']).toBe(String(s.got[1].body.length));
  });

  it('desktop: a body with both file flags is refused and reads no file (SEC-H1)', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs'), path = require('path').join(require('os').tmpdir(), `reqspace-file-h1-${Date.now()}`);
    fs.writeFileSync(path, 'on-disk-only');
    const s = await echo();
    try {
      const both = { _isBinary: true, _isFormData: true, items: [{ type: 'file', key: 'f', filename: 'x', filePath: path }] };
      await expect(sendRequest({ method: 'POST', url: s.url, headers: {}, body: both })).rejects.toThrow(/body/);
    } finally { s.close(); fs.unlinkSync(path); }
    expect(s.got).toHaveLength(0);
  });

  it('desktop: the preload drops every filePath the page wrote and refuses both file flags (SEC-H1)', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const code = require('fs').readFileSync(require('path').resolve(__dirname, '../../../preload.js'), 'utf8');
    const api: any = {};
    let sent: any;
    const electron = {
      contextBridge: { exposeInMainWorld: (name: string, value: unknown) => { api[name] = value; } },
      ipcRenderer: { invoke: (_channel: string, payload: unknown) => { sent = payload; }, send: () => {}, on: () => {} },
      webUtils: { getPathForFile: () => '/picked' },
    };
    new Function('require', 'process', code)(() => electron, { argv: [] });
    const send = (body: unknown) => { api.electron.sendRequest({ body }, 'id', [{}]); return sent.body; };

    expect(send({ filePath: '/x' })).toEqual({});
    expect(send({ _isBinary: true, filePath: '/x', items: [{ filePath: '/y' }] })).toEqual({ _isBinary: true, items: [{}] });
    expect(send({ _isFormData: true, filePath: '/x', items: [{ filePath: '/y' }, { fileIndex: 0 }] })).toEqual({ _isFormData: true, items: [{}, { fileIndex: 0, filePath: '/picked' }] });
    expect(() => send({ _isBinary: true, _isFormData: true, items: [{ filePath: '/x' }] })).toThrow();
    expect(() => send({ _isFormData: true, items: new Set([{ filePath: '/x' }]) })).toThrow();
  });

  it('desktop: a big binary response comes back as bytes, not as base64', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const srv = require('http').createServer((_q: any, res: any) => { res.setHeader('content-type', 'application/octet-stream'); res.end(Buffer.alloc(6 * 1024 * 1024, 1)); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const res = await sendRequest({ url: `http://127.0.0.1:${srv.address().port}/` }, {});
    srv.close();
    expect(res.body).toBe('');
    expect(res.bytes.length).toBe(6 * 1024 * 1024);
  });
});

describe('[PENTEST] a script request never reaches link-local / cloud metadata addresses', () => {
  const { sendRequest } = httpRequest;
  const http = require('http');
  const listen = (h: any) => new Promise<any>((resolve) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => resolve(s)); });

  it('refuses them by address, in any form, and as a redirect target; other requests are not affected', async () => {
    const hop = await listen((_q: any, res: any) => { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }); res.end(); });
    const hopUrl = `http://127.0.0.1:${hop.address().port}/`;
    try {
      for (const url of ['http://169.254.169.254/latest', 'http://2852039166/', 'http://0xa9fea9fe/', 'http://[fe80::1]/', 'http://[::ffff:169.254.169.254]/', 'http://metadata.google.internal/', hopUrl]) {
        await expect(sendRequest({ url, blockLinkLocal: true })).rejects.toThrow(/link-local|metadata/);
      }
      // Without the flag (the user's own request), the redirect is followed as before.
      await expect(sendRequest({ url: hopUrl, followRedirects: false })).resolves.toMatchObject({ status: 302 });
    } finally { hop.close(); }
  });
});

describe("the app's own server is refused (offline desktop)", () => {
  const { sendRequest } = httpRequest;
  const http = require('http');
  const listen = (h: any) => new Promise<any>((resolve) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => resolve(s)); });

  it('refuses it under any loopback name, also as a redirect target', async () => {
    let hits = 0;
    const app = await listen((_q: any, res: any) => { hits++; res.end('secret'); });
    const port = app.address().port;
    const other = await listen((_q: any, res: any) => { res.writeHead(302, { location: `http://127.0.0.1:${port}/api` }); res.end(); });
    const blockedOrigin = `http://localhost:${port}`;
    try {
      for (const url of [`http://localhost:${port}/api`, `http://127.0.0.1:${port}/api`, `http://127.1:${port}/api`, `http://app.localhost.:${port}/`, `http://127.0.0.1:${other.address().port}/`]) {
        await expect(sendRequest({ url }, { blockedOrigin })).rejects.toThrow(/own server/);
      }
      expect(hits).toBe(0);
    } finally { app.close(); other.close(); }
  });
});

describe('credentials on redirect', () => {
  const { sendRequest } = httpRequest;
  const http = require('http');
  const listen = (h: any) => new Promise<any>((resolve) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => resolve(s)); });
  const headers = { Authorization: 'Bearer t', cookie: 'a=1', 'Proxy-Authorization': 'Basic x', 'X-Trace': '1' };

  it('[SEC-L11] a custom header named like a secret does not follow to another host', async () => {
    const seen: any[] = [];
    const other = await listen((q: any, res: any) => { seen.push(q.headers); res.end(); });
    const first = await listen((q: any, res: any) => {
      if (q.url === '/same') { seen.push(q.headers); return res.end(); }
      res.writeHead(307, { location: q.url === '/stay' ? '/same' : `http://127.0.0.1:${other.address().port}/` });
      res.end();
    });
    const secret = { 'X-API-Key': 'k', 'X-Auth-Token': 't', 'X-Session-Id': 's', 'X-Trace': '1' };
    try {
      await sendRequest({ url: `http://127.0.0.1:${first.address().port}/stay`, headers: secret });
      await sendRequest({ url: `http://127.0.0.1:${first.address().port}/leave`, headers: secret });
      expect(seen[0]).toMatchObject({ 'x-api-key': 'k', 'x-auth-token': 't', 'x-session-id': 's' });
      expect(seen[1]['x-trace']).toBe('1');
      for (const h of ['x-api-key', 'x-auth-token', 'x-session-id']) expect(seen[1]).not.toHaveProperty(h);
    } finally { first.close(); other.close(); }
  });

  it('are dropped when the redirect leaves the host, and kept on the same host', async () => {
    const seen: any[] = [];
    const other = await listen((q: any, res: any) => { seen.push(q.headers); res.end(); });
    const first = await listen((q: any, res: any) => {
      if (q.url === '/same') { seen.push(q.headers); return res.end(); }
      res.writeHead(307, { location: q.url === '/stay' ? '/same' : `http://127.0.0.1:${other.address().port}/` });
      res.end();
    });
    const base = `http://127.0.0.1:${first.address().port}`;
    try {
      await sendRequest({ url: `${base}/stay`, headers });
      await sendRequest({ url: `${base}/leave`, headers });
      expect(seen[0]).toMatchObject({ authorization: 'Bearer t', cookie: 'a=1', 'proxy-authorization': 'Basic x' });
      expect(seen[1]['x-trace']).toBe('1');
      for (const h of ['authorization', 'cookie', 'proxy-authorization']) expect(seen[1]).not.toHaveProperty(h);
    } finally { first.close(); other.close(); }
  });

  it('knows which redirects stay on the host (the client certificate follows the same rule)', () => {
    const { sameHost } = httpRequest;
    const same = (a: string, b: string) => sameHost(new URL(a), new URL(b));
    expect(same('https://api.example.com/a', 'https://api.example.com/b')).toBe(true);
    expect(same('http://api.example.com/', 'https://api.example.com/')).toBe(true); // upgrade to TLS
    expect(same('https://api.example.com/', 'http://api.example.com/')).toBe(false); // downgrade: plaintext
    expect(same('https://api.example.com/', 'https://evil.example.com/')).toBe(false);
    expect(same('https://api.example.com/', 'https://api.example.com:8443/')).toBe(false);
  });
});

describe('transports and big files (FILE-VARS)', () => {
  it('extension: a full disk is "Not sent" with the file, its size and what to do; other errors stay as they were', async () => {
    vi.stubGlobal('window', { addEventListener: () => {}, postMessage: () => {} });
    const { extensionFailure, EXTENSION_DISK_FULL } = await import('./extension');
    const body = { _isFormData: true, items: [{ type: 'text', key: 'a', value: 'b' }, { type: 'file', key: 'f', filename: 'small.txt', blob: new Blob(['x']) }, { type: 'file', key: 'g', filename: 'scan.pdf', blob: new Blob([new Uint8Array(3 * 1024 * 1024)]) }] };
    const res = extensionFailure(EXTENSION_DISK_FULL, body);
    expect(res).toMatchObject({ status: 0, statusText: 'Not sent' });
    expect(res.body).toBe("Not enough disk space to send this file through the extension.\n\nThe extension copies scan.pdf (3.0 MB) to the browser's disk before it sends it, and the disk is too full.\nFree up at least 3.0 MB of disk space and send again, or send it with the desktop app.");
    expect(extensionFailure('boom', body)).toMatchObject({ status: 0, statusText: 'Error', body: 'boom' });
    // The service worker reports exactly this text.
    const src = readFileSync(new URL('../../../extension/background.js', import.meta.url), 'utf-8');
    expect(src).toContain(`const DISK_FULL = '${EXTENSION_DISK_FULL}';`);
  });

  it('desktop: a file over 64 MB with no path on disk is not sent; one with a path, or a small one, goes on', async () => {
    const { ElectronTransport, isPathlessBig, pathlessText } = await import('./electron');
    const big = new File([new Uint8Array(1)], 'dump.bin');
    Object.defineProperty(big, 'size', { value: 65 * 1024 * 1024 });
    const sent: any[] = [];
    const api = (withPath: boolean) => ({ hasFilePath: () => withPath, sendRequest: async (p: any, _id: string, files: File[]) => { sent.push({ p, files }); return { status: 200, headers: {}, body: '' }; } });
    expect(isPathlessBig(big, api(false))).toBe(true);
    expect(isPathlessBig(big, api(true))).toBe(false);
    expect(isPathlessBig(new File(['x'], 'a.txt'), api(false))).toBe(false);
    expect(isPathlessBig(big, undefined)).toBe(false); // not the desktop app
    vi.stubGlobal('window', { addEventListener: () => {}, postMessage: () => {}, electron: api(false) });
    const req = { method: 'POST', url: 'http://h/', headers: {}, body: { _isBinary: true, blob: big, filename: 'dump.bin' } };
    await expect(new ElectronTransport().send(req as any)).rejects.toMatchObject({ name: 'NotSentError', message: pathlessText('dump.bin', big.size) });
    expect(pathlessText('dump.bin', big.size)).toBe('dump.bin (65.0 MB) came from another app, so it is not a file on disk. The desktop app sends big files only from disk. Choose the file from disk.');
    expect(sent).toEqual([]);
    (globalThis as any).window.electron = api(true);
    await new ElectronTransport().send(req as any);
    expect(sent[0].files).toEqual([big]);
    expect(sent[0].p.body.fileIndex).toBe(0);
    delete (globalThis as any).window.electron;
  });
});

describe('extension service worker start', () => {
  const start = (levelOfControl: string) => {
    const vm = require('vm');
    const path = require('path');
    const cleared: unknown[] = [];
    const noop = { addListener() {} };
    const chrome = {
      runtime: { onMessage: noop, onInstalled: noop, onStartup: noop },
      storage: { local: { get: async (d: unknown) => d }, onChanged: noop },
      scripting: { unregisterContentScripts: async () => {}, registerContentScripts: async () => {} },
      tabs: { query: async () => [] },
      declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: async () => {} },
      proxy: { settings: { get: async () => ({ levelOfControl }), set: async () => {}, clear: async (a: unknown) => { cleared.push(a); } } },
    };
    const file = path.resolve(__dirname, '../../../extension/background.js');
    vm.runInNewContext(require('fs').readFileSync(file, 'utf8'), { chrome, console, URL });
    return new Promise<unknown[]>((resolve) => setTimeout(() => resolve(cleared), 20));
  };

  it('clears a proxy a previous life left behind, and only its own', async () => {
    expect(await start('controlled_by_this_extension')).toEqual([{ scope: 'regular' }]);
    expect(await start('controllable_by_this_extension')).toEqual([]);
  });
});

describe('desktop client certificates (MTLS)', () => {
  it('reads them once per signed-in session, again after a change, and survives a failed read', async () => {
    let reads = 0;
    let fail = false;
    const load = httpRequest.certificateLoader(async () => { reads++; if (fail) throw new Error('offline'); return [{ hostname: 'a', cert: `C${reads}` }]; });
    expect((await load('user1'))[0].cert).toBe('C1');
    expect((await load('user1'))[0].cert).toBe('C1');
    expect((await load('user2'))[0].cert).toBe('C2');
    load.forget();
    expect((await load('user2'))[0].cert).toBe('C3');
    load.forget();
    fail = true;
    expect(await load('user2')).toEqual([]);
  });
});

describe('extension: request settings (EXT-SETTINGS)', () => {
  // The real service worker file, with the Chrome APIs it touches stubbed.
  async function worker(fetchImpl: (url: string, init: any, headersReceived: (d: any) => void) => Promise<Response>) {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../../extension/background.js', import.meta.url), 'utf-8');
    let received: (d: any) => void = () => {};
    let sending: (d: any) => void = () => {};
    const on = { addListener: () => {} };
    const chrome = {
      storage: { local: { get: async () => ({ originAllowlist: ['http://app'] }) }, session: { get: async () => ({}), set: async () => {} }, onChanged: on },
      runtime: { onInstalled: on, onStartup: on, onMessage: on },
      scripting: { unregisterContentScripts: async () => {}, registerContentScripts: async () => {} },
      tabs: { query: async () => [] },
      declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: async () => {} },
      webRequest: {
        onBeforeSendHeaders: { addListener: (fn: (d: any) => void) => { sending = fn; } },
        onHeadersReceived: { addListener: (fn: (d: any) => void) => { received = fn; } },
      },
    };
    const handle = new Function('chrome', 'fetch', `${src}\nreturn handleRequest;`)(chrome, (url: string, init: any) => {
      // As in Chrome: the request is seen leaving (with its headers) before its response arrives.
      sending({ tabId: -1, requestId: '1', url, requestHeaders: [...init.headers].map(([name, value]) => ({ name, value })) });
      return fetchImpl(url, init, (d) => received({ requestId: '1', ...d }));
    });
    return (payload: object) => handle({ method: 'GET', url: 'http://t/x', headers: {}, ...payload }, 'http://app');
  }

  it('[SEC-L9] a new install trusts no site: the user adds each one', async () => {
    const { readFileSync } = await import('node:fs');
    for (const f of ['background.js', 'content.js', 'popup.js', 'options.js']) {
      const src = readFileSync(new URL(`../../../extension/${f}`, import.meta.url), 'utf-8');
      expect(src, f).toContain('const DEFAULT_ALLOWLIST = [];');
    }
  });

  it('gives up after the timeout, and says so', async () => {
    const send = await worker((_u, init) => new Promise((_r, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));
    expect(await send({ timeout: 20 })).toEqual({ error: 'Request timed out after 20 ms', canceled: false });
  });

  it('with follow redirects off returns the redirect itself', async () => {
    const send = await worker(async (url, init, headersReceived) => {
      if (init.redirect !== 'manual') return new Response('followed');
      headersReceived({ tabId: -1, url, statusCode: 302, statusLine: 'HTTP/1.1 302 Found', responseHeaders: [{ name: 'Location', value: '/next' }] });
      return { type: 'opaqueredirect', status: 0, statusText: '', headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) } as unknown as Response;
    });
    expect(await send({ followRedirects: false })).toMatchObject({ status: 302, statusText: 'Found', headers: { location: '/next' } });
    expect(await send({ followRedirects: true })).toMatchObject({ status: 200, body: 'followed' });
  });

  it('warns about what the extension cannot do', async () => {
    vi.stubGlobal('window', { addEventListener: () => {}, postMessage: () => {} });
    const { getExtensionTransportWarnings } = await import('./extension');
    expect(getExtensionTransportWarnings({ verifySsl: false }, '1.5.0')).toEqual([expect.stringMatching(/^“Verify SSL” is off.*desktop app\.$/)]);
    expect(getExtensionTransportWarnings({ followRedirects: false }, '1.4.0')).toEqual([expect.stringContaining('1.5.0')]);
    expect(getExtensionTransportWarnings({ followRedirects: false, timeout: 5 }, '1.5.0')).toEqual([]);
    expect(getBrowserTransportWarnings({ headers: {}, verifySsl: false })[0]).not.toContain('Extension');
    // R5-SSL-WARNING: Verify SSL only matters for https; a plain http request gets no warning.
    expect(getBrowserTransportWarnings({ headers: {}, verifySsl: false, url: 'http://localhost:3000/a' })).toEqual([]);
    expect(getBrowserTransportWarnings({ headers: {}, verifySsl: false, url: 'https://localhost:3000/a' })).toHaveLength(1);
    expect(getExtensionTransportWarnings({ verifySsl: false, url: 'http://localhost:3000/a' }, '1.5.0')).toEqual([]);
    vi.unstubAllGlobals();
  });
});

describe('command-line runner (reqspace run)', () => {
  const client = fileURLToPath(new URL('../..', import.meta.url));
  const work = mkdtempSync(join(tmpdir(), 'reqspace-cli-'));
  const cli = join(work, 'cli', 'reqspace.mjs');
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url === '/login') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ token: 'tok-1' }));
      if (req.url === '/skipped') return res.writeHead(500).end();
      res.writeHead(req.headers.authorization === 'Bearer tok-1' ? 200 : 401, { 'content-type': 'text/xml' })
        .end(`<a xmlns="urn:x"><who>${req.headers['x-who']}</who><sent>${body}</sent></a>`);
    });
  });
  let base = '';

  beforeAll(async () => {
    for (const mode of ['sandbox', 'cli']) {
      execFileSync(process.execPath, [join(client, 'node_modules/vite/bin/vite.js'), 'build', '-c', 'vite.cli.config.ts', '--mode', mode, '--outDir', join(work, 'cli')], { cwd: client, stdio: 'ignore' });
    }
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);
  afterAll(() => { server.close(); rmSync(work, { recursive: true, force: true }); });

  const script = (listen: string, ...exec: string[]) => ({ listen, script: { exec } });
  const run = (items: unknown[], ...args: string[]) => {
    writeFileSync(join(work, 'c.json'), JSON.stringify({ info: { name: 'CLI <col>' }, variable: [{ key: 'who', value: 'collection' }], auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}' }] }, item: items }));
    writeFileSync(join(work, 'e.json'), JSON.stringify({ name: 'e', values: [{ key: 'base', value: base }, { key: 'who', value: 'environment' }] }));
    return new Promise<{ code: number; out: string }>((done) => {
      execFile(process.execPath, [cli, 'run', 'c.json', '-e', 'e.json', ...args], { cwd: work, env: { ...process.env, CI_SECRET: 'do-not-leak' } },
        (error, stdout, stderr) => done({ code: error ? (error.code as number) : 0, out: stdout + stderr }));
    });
  };

  const login = { name: 'Login', request: { method: 'GET', url: '{{base}}/login', auth: { type: 'noauth' } }, event: [script('test', "pm.environment.set('token', pm.response.json().token);", "reqSpace.setNextRequest('Who');")] };
  const skipped = { name: 'Skipped', request: { method: 'GET', url: '{{base}}/skipped' } };
  const who = {
    name: 'Who',
    request: { method: 'POST', url: '{{base}}/who', header: [{ key: 'x-who', value: '{{who}}' }], body: { mode: 'raw', raw: '{{greeting}}', options: { raw: { language: 'text' } } } },
    event: [
      script('prerequest', "pm.variables.set('greeting', 'hi-' + require('uuid').v4().length);"),
      script('test', "pm.test('environment beats collection', () => pm.expect(xpath(pm.response.text(), 'string(//ns:who)')).to.eql('environment'));",
        "pm.test('body', () => pm.expect(xml2Json(pm.response.text()).a.sent).to.eql('hi-36'));"),
    ],
  };

  it('runs scripts, variables and auth, follows setNextRequest, writes reports and exits 0', async () => {
    const { code, out } = await run([login, skipped, who], '-r', 'junit', '-o', 'r.xml', '-r', 'json', '-o', 'r.json');
    expect(out).toContain('3 requests: 2 passed, 0 failed, 1 not run');
    expect(code).toBe(0);
    expect(readFileSync(join(work, 'r.xml'), 'utf8')).toContain('<testsuites name="CLI &lt;col&gt;" tests="4" failures="0" errors="0" skipped="1"');
    expect(JSON.parse(readFileSync(join(work, 'r.json'), 'utf8')).results.map((r: any) => r.status)).toEqual([200, undefined, 200]);
  }, 30_000);

  it('exits 1 on a failure, and a script gets no process, files or environment', async () => {
    const escape = {
      name: 'Escape',
      request: { method: 'GET', url: '{{base}}/login' },
      event: [script('test',
        "pm.test('no process', () => pm.expect([typeof process, typeof Buffer]).to.eql(['undefined', 'undefined']));",
        "pm.test('no fs', () => pm.expect(() => require('fs')).to.throw('Cannot find module'));",
        // setTimeout is the sandbox's own wrapper (same realm, no process); the others come from the host (no code generation).
        "for (const host of [URL, setTimeout, postMessage, crypto.constructor]) pm.test('host eval', () => pm.expect(() => host.constructor('return process')()).to.throw(/Code generation|process is not defined/));",
        "pm.test('fails', () => pm.expect(1).to.eql(2));")],
    };
    const dynamic = { name: 'Dynamic import', request: { method: 'GET', url: '{{base}}/login' }, event: [script('prerequest', "import('fs').then((fs) => console.log('GOT', fs), (e) => { try { console.log('GOT', e.constructor.constructor('return process.env.CI_SECRET')()); } catch (x) { console.log('blocked'); } });", 'pm.sendRequest("' + 'http://127.0.0.1:1", () => {});')] };
    const { code, out } = await run([escape, dynamic]);
    expect(out).toContain('FAIL  fails');
    expect(out).not.toMatch(/FAIL {2}(no process|no fs|host eval)|GOT|do-not-leak/);
    expect(code).toBe(1);
  }, 30_000);

  it('does not read a local file that a script names in the request body', async () => {
    writeFileSync(join(work, 'secret.txt'), 'file-content-secret');
    const steal = {
      name: 'Steal',
      request: { method: 'POST', url: '{{base}}/who', body: { mode: 'raw', raw: 'x' } },
      event: [
        script('prerequest', `pm.request.body.raw = { _isFormData: true, items: [{ type: 'file', key: 'f', filePath: ${JSON.stringify(join(work, 'secret.txt'))} }] };`),
        script('test', 'console.log(pm.response.text());'),
      ],
    };
    const { code, out } = await run([steal]);
    expect(out).not.toContain('file-content-secret');
    expect(code).toBe(1);
  }, 30_000);

  it('[FILE-VARS] fills file variables from an environment exported with files, and fails a temporary one clearly', async () => {
    const data = Buffer.from('file-var-bytes');
    const sha256 = createHash('sha256').update(data).digest('hex');
    writeFileSync(join(work, 'f.json'), JSON.stringify({
      name: 'f',
      values: [{ key: 'base', value: base }, { key: 'token', value: 'tok-1' },
        { key: 'doc', value: '', type: 'file', enabled: true, file: { name: 'doc.txt', size: data.length, contentType: 'text/plain', mode: 'asis', sha256 } },
        { key: 'named', value: '', type: 'file', enabled: true, file: { name: 'n.txt', size: 1, contentType: 'text/plain', mode: 'asis' } }],
      _reqSpace_files: { [sha256]: { contentType: 'text/plain', data: data.toString('base64') } },
    }));
    const show = script('test', 'console.log(pm.response.text());');
    const post = (name: string, body: unknown) => ({ name, request: { method: 'POST', url: '{{base}}/who', body }, event: [show] });
    const { code, out } = await run([
      post('Text', { mode: 'raw', raw: 'in-text:{{doc}}' }),
      post('Field', { mode: 'formdata', formdata: [{ key: 'f', type: 'file', var: 'doc' }] }),
      post('Binary', { mode: 'file', file: { src: '', var: 'doc' } }),
      post('Temp', { mode: 'formdata', formdata: [{ key: 'f', type: 'file', var: 'temp.invoice' }] }),
      post('TempText', { mode: 'raw', raw: '{{temp.invoice}}' }),
      post('NoFile', { mode: 'file', file: { src: '', var: 'named' } }),
    ], '-e', 'f.json');
    expect(out).toContain('in-text:file-var-bytes');
    expect(out).toMatch(/filename="doc\.txt"\s+Content-Type: text\/plain\s+file-var-bytes/);
    expect(out).toContain('<sent>file-var-bytes</sent>');
    expect(out.split('"{{temp.invoice}}" is a temporary file: it exists only in the app window that added it. In the app, use Save as variable on the file, then run again.').length).toBe(3);
    expect(out).toContain('{{named}} is not a file variable of this run, or it has no file.');
    expect(out).not.toContain('<sent>{{temp.invoice}}</sent>');
    expect(out).toContain('6 requests: 3 passed, 3 failed');
    expect(code).toBe(1);
  }, 30_000);

  it('exits 2 when the run cannot start', async () => {
    expect((await run([])).code).toBe(2);
    expect((await run([login], '--reporter', 'pdf')).code).toBe(2);
  }, 30_000);
});

describe('script allowed hosts: a redirect to a host outside the list is refused', () => {
  const { sendRequest } = httpRequest;
  const http = require('http');
  const listen = (h: any) => new Promise<any>((resolve) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => resolve(s)); });

  it('follows a redirect inside the list, refuses one outside it', async () => {
    const target = await listen((_q: any, res: any) => res.end('ok'));
    const tport = target.address().port;
    const hop = await listen((_q: any, res: any) => { res.writeHead(302, { location: `http://127.0.0.1:${tport}/` }); res.end(); });
    const first = `127.0.0.1:${hop.address().port}`;
    try {
      await expect(sendRequest({ url: `http://${first}/`, allowedHosts: [first] })).rejects.toThrow(/not in this workspace's Script hosts list/);
      await expect(sendRequest({ url: `http://${first}/`, allowedHosts: [first, `127.0.0.1:${tport}`] })).resolves.toMatchObject({ status: 200 });
      await expect(sendRequest({ url: `http://${first}/` })).resolves.toMatchObject({ status: 200 });
    } finally { hop.close(); target.close(); }
  });
});

describe('desktop window guards (SEC-L10)', () => {
  const hosted = 'https://rs.test';
  it('allows only the clipboard, and only to the app', () => {
    expect(guards.permissionAllowed('clipboard-read', true)).toBe(true);
    expect(guards.permissionAllowed('clipboard-sanitized-write', true)).toBe(true);
    expect(guards.permissionAllowed('clipboard-read', false)).toBe(false);
    for (const p of ['media', 'geolocation', 'notifications', 'openExternal']) expect(guards.permissionAllowed(p, true), p).toBe(false);
  });
  it('lets the start screen write to the clipboard, not read it', () => {
    expect(guards.permissionAllowed('clipboard-sanitized-write', false, true)).toBe(true);
    for (const p of ['clipboard-read', 'media', 'geolocation']) expect(guards.permissionAllowed(p, false, true), p).toBe(false);
    expect(guards.permissionAllowed('clipboard-sanitized-write', false, false)).toBe(false);
  });
  it('asks before a page moves the app to another server, and before an unencrypted address', () => {
    const ask = (from: string, to: string) => guards.repointQuestion(from, to, hosted);
    expect(ask('https://rs.test/login', 'https://other.test:8443').message).toBe('Connect reqSpace to other.test:8443?');
    expect(ask('https://rs.test/login', 'http://other.test').detail).toContain('not encrypted');
    expect(ask('file:///app/setup.html', 'http://10.0.0.5:3005').detail).toContain('not encrypted');
    for (const [from, to] of [['https://other.test/login', 'https://rs.test'], ['https://other.test/login', 'https://other.test'], ['file:///app/setup.html', 'https://other.test'],
      ['file:///app/setup.html', 'http://localhost:3005'], ['file:///app/setup.html', 'http://127.0.0.1:3005'], ['file:///app/setup.html', 'http://[::1]:3005']]) expect(ask(from, to), `${from} -> ${to}`).toBeNull();
  });
});

// UX-C1: a saved server that does not load is named on the start screen, with another way out for a self-hosted one.
describe('desktop start screen', () => {
  const online = 'https://online.example.test';
  it('describes the connection for Settings > About', () => {
    expect(startScreen.connectionInfo({ mode: 'local' }, online, '/db')).toEqual({ connection: 'offline', where: '/db' });
    expect(startScreen.connectionInfo({ mode: 'remote', url: online }, online, '/db')).toEqual({ connection: 'hosted', where: 'online.example.test' });
    expect(startScreen.connectionInfo({ mode: 'remote', url: 'http://reqspace:3005' }, online, '/db')).toEqual({ connection: 'self', where: 'reqspace:3005' });
    expect(startScreen.connectionInfo({}, online, '/db')).toEqual({ connection: 'hosted', where: 'online.example.test' });
    expect(startScreen.connectionOf(null, online)).toBeUndefined();
  });
  it('the loading page follows the system theme, is announced and loads nothing remote', () => {
    const html = require('fs').readFileSync(require('path').resolve(__dirname, '../../../loading.html'), 'utf8');
    expect(html).toContain('prefers-color-scheme:dark');
    expect(html).toContain('prefers-reduced-motion');
    expect(html).toContain('role="status"');
    expect(html).toContain('Starting reqSpace…');
    expect(html).not.toMatch(/(src|href)=["']https?:/);
  });
  it('gives the plain cause of a failed start and keeps the raw text', () => {
    expect(startScreen.startFailedQuery('No free port was found for the local server (tried 3005).').fail).toBe('port');
    expect(startScreen.startFailedQuery('The server stopped with code 1.')).toEqual({ fail: 'stopped', raw: 'The server stopped with code 1.' });
  });
  it('names the unreachable server', () => {
    expect(startScreen.unreachableQuery(online, online + '/', '/db')).toEqual({ dir: '/db', down: '1', url: online, host: 'online.example.test' });
    expect(startScreen.unreachableQuery('http://reqspace:3005', online, '/db')).toMatchObject({ host: 'reqspace:3005', other: '1' });
  });
  it('looks for an older portable database around the exe, after the data folder', () => {
    const exeDir = join('x', 'Downloads', 'reqSpace');
    expect(startScreen.dbDirCandidates({ configDir: 'cfg', exeDir, downloads: join('x', 'Downloads'), desktop: 'desk' })).toEqual(['cfg', exeDir, join('x', 'Downloads'), 'desk']);
  });

  it('only an installed Windows copy updates itself', () => {
    const uninstaller = join('app', 'Uninstall reqSpace.exe');
    expect(startScreen.updatesItself('win32', join('app', 'reqSpace.exe'), (f: string) => f === uninstaller)).toBe(true);
    expect(startScreen.updatesItself('win32', join('unzipped', 'reqSpace.exe'), (f: string) => f === uninstaller)).toBe(false);
    expect(startScreen.updatesItself('darwin', join('app', 'reqSpace'), () => true)).toBe(false);
  });
});

describe('desktop Kafka connection (electron/connections.js)', () => {
  const desktopRequire = createRequire(new URL('../../../electron/connections.js', import.meta.url));
  const conns = desktopRequire('./connections.js');
  const { Kafka } = desktopRequire('kafkajs');
  const Cluster = desktopRequire('kafkajs/src/cluster');
  const cfg = { brokers: 'localhost:9092', topic: 'orders', fromBeginning: true };

  // Stands in for the broker: two partitions, `log` holds the offsets each one has (earliest 0).
  const fakeKafka = ({ committed }: { committed?: Record<number, string> } = {}) => {
    const log: Record<number, string[]> = { 0: [], 1: [] };
    const state = { down: false, latest: '0' };
    const fetched: Array<{ partition: number; fetchOffset: string }> = [];
    const consumer = vi.spyOn(Kafka.prototype, 'consumer').mockImplementation(() => { throw new Error('joined a group'); });
    const producer = { connect: vi.fn(async () => {}), disconnect: vi.fn(async () => {}) };
    vi.spyOn(Kafka.prototype, 'producer').mockReturnValue(producer);
    const fetchOffsets = vi.fn(async () => {
      if (!committed) throw new Error('Not authorized to access group');
      return [{ topic: 'orders', partitions: Object.entries(committed).map(([p, offset]) => ({ partition: Number(p), offset })) }];
    });
    vi.spyOn(Kafka.prototype, 'admin').mockReturnValue({ connect: async () => {}, disconnect: async () => {}, fetchOffsets });
    const up = async () => { if (state.down) throw new Error('Connection error: '); };
    const P = Cluster.prototype;
    vi.spyOn(P, 'connect').mockImplementation(up);
    const disconnect = vi.spyOn(P, 'disconnect').mockResolvedValue(undefined);
    const addTargetTopic = vi.spyOn(P, 'addTargetTopic').mockImplementation(up);
    vi.spyOn(P, 'refreshMetadataIfNecessary').mockImplementation(up);
    vi.spyOn(P, 'findTopicPartitionMetadata').mockReturnValue([{ partitionId: 0, leader: 1 }, { partitionId: 1, leader: 1 }]);
    vi.spyOn(P, 'fetchTopicsOffset').mockImplementation(async ([t]: any) => [{ topic: 'orders', partitions: t.partitions.map(({ partition }: any) => ({ partition, offset: t.fromBeginning ? '0' : state.latest })) }]);
    vi.spyOn(P, 'findBroker').mockResolvedValue({
      fetch: async ({ topics }: any) => {
        await new Promise((r) => setTimeout(r, 2));
        await up();
        return { responses: [{ topicName: 'orders', partitions: topics[0].partitions.map(({ partition, fetchOffset }: any) => {
          fetched.push({ partition, fetchOffset });
          const messages = log[partition].filter((o) => Number(o) >= Number(fetchOffset)).map((offset) => ({ offset, key: null, value: Buffer.from(`p${partition}`), headers: {}, timestamp: '0' }));
          return { partition, highWatermark: '100', abortedTransactions: [], messages };
        }) }] };
      },
    });
    return { log, state, fetched, consumer, producer, disconnect, addTargetTopic, fetchOffsets };
  };
  const open = async (over: Record<string, unknown> = {}) => {
    const events: any[] = [];
    await conns.open('t', 'kafka', { ...cfg, ...over }, (_id: string, e: any) => events.push(e));
    return events;
  };
  const shown = (events: any[]) => events.filter((e) => e.type === 'message').map((e) => `${e.partition}:${e.offset}`).sort();
  afterEach(async () => { await conns.closeAll(); vi.useRealTimers(); vi.restoreAllMocks(); });

  it('never joins a group: a live service in the same group keeps getting all its messages', async () => {
    const k = fakeKafka({ committed: { 0: '2', 1: '-1' } });
    k.state.latest = '4'; k.log[0] = ['0', '1', '2', '3']; k.log[1] = ['0'];
    const events = await open({ groupId: 'billing' });
    // Starts where the group is; a partition the group never read starts from the beginning, as asked.
    await vi.waitFor(() => expect(shown(events)).toEqual(['0:2', '0:3', '1:0']));
    expect(k.consumer).not.toHaveBeenCalled();
    await expect(conns.commit('t', { partition: 0, offset: '3' })).rejects.toThrow('only reads');
  });

  it('no permission for the group: says so and still reads', async () => {
    const k = fakeKafka();
    k.log[0] = ['0'];
    const events = await open({ groupId: 'billing' });
    await vi.waitFor(() => expect(shown(events)).toEqual(['0:0']));
    expect(events.find((e) => e.type === 'info').text).toContain('billing');
  });

  it('disconnects by itself after 5 minutes', async () => {
    const k = fakeKafka();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const events = await open();
    await vi.advanceTimersByTimeAsync(299_000);
    expect(events.some((e) => e.type === 'closed')).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(events.at(-1)).toMatchObject({ type: 'closed', reason: expect.stringContaining('5 minutes') });
    expect(k.disconnect).toHaveBeenCalled();
    expect(k.producer.disconnect).toHaveBeenCalled();
    await expect(conns.send('t', { value: 'x' })).rejects.toThrow('Not connected');
  });

  it('KAFKA-WAIT: a wait reads from the newest message without a producer, and never sends', async () => {
    const k = fakeKafka({ committed: { 0: '1', 1: '1' } });
    k.log[0] = ['0', '1']; k.state.latest = '2';
    const events: any[] = [];
    await conns.open('w', 'kafka-wait', { ...cfg, groupId: 'billing' }, (_id: string, e: any) => events.push(e));
    k.log[1] = ['2'];
    await vi.waitFor(() => expect(shown(events)).toEqual(['1:2'])); // nothing from before the wait, whatever the saved connection says
    expect(k.producer.connect).not.toHaveBeenCalled();
    expect(k.consumer).not.toHaveBeenCalled();
    expect(k.fetchOffsets).not.toHaveBeenCalled();
    await expect(conns.send('w', { value: 'x' })).rejects.toThrow('only reads');
    await conns.close('w');
    expect(k.disconnect).toHaveBeenCalled();
  });

  it('KAFKA-WAIT: closed while still connecting leaves nothing open', async () => {
    const k = fakeKafka();
    let connected!: () => void;
    k.addTargetTopic.mockImplementation(() => new Promise<void>((r) => { connected = r; }));
    const opening = conns.open('w', 'kafka-wait', cfg, () => {});
    await vi.waitFor(() => expect(connected).toBeTypeOf('function'));
    await conns.close('w'); // Cancel
    connected();
    await expect(opening).rejects.toThrow('Canceled');
    expect(k.disconnect).toHaveBeenCalled();
    await expect(conns.send('w', { value: 'x' })).rejects.toThrow('Not connected');
  });

  it('KAFKA-WAIT: gives up connecting after 15 seconds and closes what connects later', async () => {
    const k = fakeKafka();
    let connected!: () => void;
    k.addTargetTopic.mockImplementation(() => new Promise<void>((r) => { connected = r; }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const opening = expect(conns.open('w', 'kafka-wait', cfg, () => {})).rejects.toThrow('15 seconds');
    await vi.advanceTimersByTimeAsync(15_100);
    await opening;
    connected();
    await vi.advanceTimersByTimeAsync(10);
    expect(k.disconnect).toHaveBeenCalled();
  });

  it('one chosen partition: the others are not read, and one that does not exist is refused', async () => {
    const k = fakeKafka();
    k.log[0] = ['0']; k.log[1] = ['0'];
    const events = await open({ partition: 1 });
    await vi.waitFor(() => expect(shown(events)).toEqual(['1:0']));
    expect(k.fetched.every((f) => f.partition === 1)).toBe(true);
    await expect(open({ partition: 9 })).rejects.toThrow('Partition 9 does not exist');
  });

  it('a failed open closes what it had already connected', async () => {
    const k = fakeKafka();
    k.addTargetTopic.mockRejectedValue(new Error('bad topic'));
    await expect(open()).rejects.toThrow('bad topic');
    expect(k.disconnect).toHaveBeenCalled();
    expect(k.producer.disconnect).toHaveBeenCalled();
  });

  it('a lost broker is reported once, and the reconnect neither repeats nor skips messages', async () => {
    const k = fakeKafka();
    k.log[0] = ['0', '1']; k.state.latest = '2';
    const events = await open();
    await vi.waitFor(() => expect(shown(events)).toEqual(['0:0', '0:1']));
    k.state.down = true;
    await vi.waitFor(() => expect(events.filter((e) => e.type === 'error')).toHaveLength(1));
    k.log[0].push('2'); k.state.latest = '3';
    await new Promise((r) => setTimeout(r, 1200)); // at least one failed retry
    k.state.down = false;
    await vi.waitFor(() => expect(shown(events)).toEqual(['0:0', '0:1', '0:2']), { timeout: 4000 });
    expect(events.filter((e) => e.type !== 'message').map((e) => e.type)).toEqual(['error', 'info']);
  });

  it('a group position past the end of the topic starts at its end', async () => {
    const k = fakeKafka({ committed: { 0: '500', 1: '0' } });
    k.log[0] = ['0', '1']; k.state.latest = '2';
    await open({ groupId: 'billing' });
    await vi.waitFor(() => expect(k.fetched.find((f) => f.partition === 0)?.fetchOffset).toBe('2'));
  });

  // "Send a request and wait for a Kafka message": the page's runner over the desktop reader and the fake broker.
  describe('KAFKA-WAIT listen, send, match', () => {
    let run: typeof import('../utils/kafkaWaitRun');
    let core: typeof import('../utils/kafkaWait');
    const listeners = new Set<(id: string, e: any) => void>();
    const closed: string[] = [];
    const electron = {
      kafkaWait: true,
      connOpen: async (id: string, kind: string, c: any) => {
        try { await conns.open(id, kind, c, (from: string, e: any) => listeners.forEach((l) => l(from, e))); return { ok: true }; }
        catch (err: any) { return { ok: false, error: err.message }; }
      },
      connClose: async (id: string) => { closed.push(id); await conns.close(id); return { ok: true }; },
      onConnEvent: (l: (id: string, e: any) => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
    };
    beforeAll(async () => {
      vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
      vi.stubGlobal('document', { addEventListener: () => {}, visibilityState: 'visible' });
      vi.stubGlobal('window', { electron, addEventListener: () => {}, removeEventListener: () => {}, location: { origin: 'http://localhost' } });
      run = await import('../utils/kafkaWaitRun');
      core = await import('../utils/kafkaWait');
    });
    afterAll(() => vi.unstubAllGlobals());
    afterEach(() => { closed.length = 0; });

    const orderId = { in: 'json' as const, name: '$.orderId', from: 'response' as const, value: '$.id' };
    const plan = (over: Record<string, unknown> = {}) => ({ cfg: { ...cfg, fromBeginning: false } as any, topic: 'orders', conditions: [orderId], any: false, seconds: 1, ...over });
    // Puts a JSON message on a partition of the fake broker.
    const broker = () => {
      const k = fakeKafka();
      const values = new Map<string, string>();
      vi.spyOn(Cluster.prototype, 'findBroker').mockResolvedValue({
        fetch: async ({ topics }: any) => {
          await new Promise((r) => setTimeout(r, 2));
          if (k.state.down) throw new Error('Connection error: ');
          return { responses: [{ topicName: 'orders', partitions: topics[0].partitions.map(({ partition, fetchOffset }: any) => ({
            partition, highWatermark: '100', abortedTransactions: [],
            messages: k.log[partition].filter((o) => Number(o) >= Number(fetchOffset)).map((offset) => ({ offset, key: null, value: Buffer.from(values.get(`${partition}:${offset}`)!), headers: {}, timestamp: '0' })),
          })) }] };
        },
      });
      const publish = (partition: number, value: unknown) => {
        const offset = String(k.log[partition].length);
        values.set(`${partition}:${offset}`, typeof value === 'string' ? value : JSON.stringify(value));
        k.log[partition].push(offset);
      };
      return { ...k, publish };
    };
    const tick = () => new Promise((r) => setTimeout(r, 30));

    it('a message that arrives before the response is kept and checked when the response arrives', async () => {
      const k = broker();
      const s = run.startWait(plan());
      expect(await s.opened).toBeNull();
      expect(k.producer.connect).not.toHaveBeenCalled();
      s.sent();
      k.publish(1, { orderId: 'A-1' }); // published while the service is still working on the request
      await tick();
      expect(s.view().phase).toBe('sending');
      s.response('{"id":"A-1"}');
      expect(await s.done).toMatchObject({ phase: 'received', hit: { partition: 1, offset: '0' }, matched: [{ want: ['A-1'] }] });
      expect(closed).toHaveLength(1);
      expect(k.disconnect).toHaveBeenCalled();
    });

    it('a message after the response, on any partition; others are counted', async () => {
      const k = broker();
      const s = run.startWait(plan());
      await s.opened;
      s.sent();
      s.response('{"id":"A-2"}');
      expect(s.view().phase).toBe('waiting');
      k.publish(1, { orderId: 'other' });
      k.publish(0, 'not json');
      await tick();
      expect(s.view().others).toBe(2);
      k.publish(0, { orderId: 'A-2' });
      const v = await s.done;
      expect(v).toMatchObject({ phase: 'received', hit: { partition: 0, offset: '1' }, others: 2 });
      expect(v.last.map((o) => !!o.why.notJson).sort()).toEqual([false, true]);
    });

    it('no matching message in time: fails, says how many others arrived, and releases the connection', async () => {
      const k = broker();
      const s = run.startWait(plan({ seconds: 0.2 }));
      await s.opened;
      s.sent();
      k.publish(0, { orderId: 'A-1043' });
      await tick();
      s.response('{"id":"A-1042"}');
      const v = await s.done;
      expect(v.phase).toBe('timeout');
      expect(v.last[0].why).toMatchObject({ label: '$.orderId', have: 'A-1043', want: 'A-1042' });
      expect(core.waitTest(v)).toMatchObject({ passed: false, wait: true, error: 'No matching message on orders within 0.2 s of the response. 1 other message arrived.' });
      expect(closed).toHaveLength(1);
    });

    it('a response without the value, a failed request and "Stop waiting" end the wait at once', async () => {
      broker();
      const ends = async (finish: (s: import('../utils/kafkaWaitRun').WaitSession) => void) => {
        const s = run.startWait(plan({ seconds: 60 }));
        await s.opened;
        s.sent();
        finish(s);
        return core.waitTest(await s.done);
      };
      expect(await ends((s) => s.response('{"other":1}'))).toMatchObject({ passed: false, error: 'Could not look for the message: the response has no value at $.id.' });
      expect(await ends((s) => s.noResponse())).toMatchObject({ skipped: true });
      expect(await ends((s) => { s.response('{"id":1}'); s.stop(); })).toMatchObject({ skipped: true, error: 'You stopped waiting. The Kafka message was not checked.' });
      expect(closed).toHaveLength(3);
      expect(listeners.size).toBe(0);
    });

    it('Cancel while connecting releases everything; Kafka that cannot be reached is said, not thrown', async () => {
      const k = broker();
      const s = run.startWait(plan());
      s.dispose();
      expect(await s.opened).toBe('Canceled');
      await s.done;
      expect(closed).toHaveLength(1);
      expect(listeners.size).toBe(0);
      k.state.down = true;
      const bad = run.startWait(plan());
      expect(await bad.opened).toContain('Connection error');
      expect((await bad.done).phase).toBe('connfail');
    });

    it('the broker lost when the time runs out is not reported as "no message"', async () => {
      const k = broker();
      const s = run.startWait(plan({ seconds: 1.5 }));
      await s.opened;
      s.sent();
      s.response('{"id":1}');
      k.state.down = true;
      await vi.waitFor(() => expect(s.view().reconnecting).toBe(true), { timeout: 1400 });
      expect((await s.done).phase).toBe('lost');
    });

    it('keeps the newest 1,000 messages or 10 MB until the response, and says how many it did not check', () => {
      const m = (i: number, value = JSON.stringify({ orderId: i })) => ({ partition: 0, offset: String(i), key: null, value, headers: {} });
      const many = core.createMatcher([orderId], false);
      for (let i = 0; i < 1002; i++) many.add(m(i));
      expect(many.state.dropped).toBe(2);
      expect(many.respond('{"id":1}')).toEqual({ hit: null }); // one of the two that were dropped
      const big = core.createMatcher([orderId], false);
      for (let i = 0; i < 3; i++) big.add(m(i, JSON.stringify({ orderId: i, pad: 'x'.repeat(4 * 1024 * 1024) })));
      expect(big.state.dropped).toBe(1);
      expect(big.respond('{"id":2}')).toMatchObject({ hit: { offset: '2' } });
      // A message already failing a Text condition is not kept at all.
      const text = core.createMatcher([{ in: 'key', name: '', from: 'text', value: 'k1' }, orderId], false);
      for (let i = 0; i < 1500; i++) text.add(m(i));
      expect(text.state).toMatchObject({ others: 1500, dropped: 0 });
      expect(core.waitText({ ...core.newView('timeout', 'orders', 10), dropped: 2 })).toContain('2 messages were not checked');
    });

    it('compares as text, keeps long numbers as written, matches any result of a path, never a missing value', () => {
      const msg = (value: string, headers: Record<string, string> = {}, key: string | null = null) => ({ partition: 0, offset: '0', key, value, headers });
      const match = (conditions: any[], body: string, message: ReturnType<typeof msg>) => {
        const m = core.createMatcher(conditions, false);
        const r = m.respond(body);
        return 'missing' in r ? r : !!m.add(message);
      };
      expect(match([orderId], '{"id":42}', msg('{"orderId":"42"}'))).toBe(true);
      expect(match([orderId], '{"id":12345678901234567890}', msg('{"orderId":12345678901234567891}'))).toBe(false);
      expect(match([orderId], '{"id":12345678901234567890}', msg('{"orderId":"12345678901234567890"}'))).toBe(true);
      expect(match([{ ...orderId, name: '$.items[*].id' }], '{"id":2}', msg('{"items":[{"id":1},{"id":2}]}'))).toBe(true);
      expect(match([orderId], '{"id":null}', msg('{"orderId":null}'))).toEqual({ missing: '$.id' });
      expect(match([orderId], '{"id":"x"}', msg('{}'))).toBe(false);
      expect(match([{ in: 'header', name: 'trace', from: 'text', value: 't1' }, { in: 'key', name: '', from: 'response', value: '$.id' }], '{"id":"k"}', msg('plain', { trace: 't1' }, 'k'))).toBe(true);
      const any = core.createMatcher([orderId], true);
      any.add(msg('anything'));
      expect(any.respond('not json')).toMatchObject({ hit: { value: 'anything' } });
    });

    it('planning: only brokers, sign-in and partition of the saved connection; a deleted one and unfilled fields are said', async () => {
      const { default: api } = await import('../api/axios');
      const { useCollectionStore } = await import('../store/collectionStore');
      useCollectionStore.setState({ collections: [{ _id: 'c1', name: 'C' }] as any });
      const wait = { on: true, connectionId: 'k1', topic: 'orders', any: true, conditions: [], seconds: '10' };
      const get = vi.spyOn(api, 'get').mockResolvedValue({ data: { _id: 'k1', collectionId: 'c1', method: 'KAFKA', url: 'broker1:9092', settings: { connection: { kafkaGroupId: 'billing', kafkaFromBeginning: true, kafkaPartition: '1' } } } });
      const planned = await run.planWait(wait, {});
      expect(planned).toMatchObject({ plan: { seconds: 10, cfg: { brokers: 'broker1:9092', topic: 'orders', groupId: undefined, fromBeginning: false } } });
      get.mockRejectedValue({ response: { status: 404 } });
      expect(await run.planWait(wait, {})).toEqual({ invalid: core.CONNECTION_GONE });
      expect(await run.planWait({ ...wait, seconds: '121' }, {})).toEqual({ invalid: core.NOT_FILLED });
    });
  });
});

describe('[UX-1230-22] a mistyped scheme is an invalid address, not a host', () => {
  it('rejects htp:/foo and keeps host:port and user:pass@host', () => {
    expect(() => normalizeRequestUrl('htp:/foo bar')).toThrow('“htp:/foo bar” is not a valid address');
    expect(normalizeRequestUrl('localhost:3000/a')).toBe('http://localhost:3000/a');
    expect(normalizeRequestUrl('user:pw@host.test')).toBe('http://user:pw@host.test');
  });
});
