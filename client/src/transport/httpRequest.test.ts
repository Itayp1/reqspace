// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { BrowserTransport, getBrowserTransportWarnings } from './browser';
// @ts-expect-error CommonJS module shared with the Electron main process
import httpRequest from '../../../electron/httpRequest.js';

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
    const on = { addListener: () => {} };
    const chrome = {
      storage: { local: { get: async () => ({ originAllowlist: ['http://app'] }) }, session: { get: async () => ({}), set: async () => {} }, onChanged: on },
      runtime: { onInstalled: on, onStartup: on, onMessage: on },
      scripting: { unregisterContentScripts: async () => {}, registerContentScripts: async () => {} },
      tabs: { query: async () => [] },
      declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: async () => {} },
      webRequest: { onHeadersReceived: { addListener: (fn: (d: any) => void) => { received = fn; } } },
    };
    const handle = new Function('chrome', 'fetch', `${src}\nreturn handleRequest;`)(chrome, (url: string, init: any) => fetchImpl(url, init, received));
    return (payload: object) => handle({ method: 'GET', url: 'http://t/x', headers: {}, ...payload }, 'http://app');
  }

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
    expect(getExtensionTransportWarnings({ verifySsl: false }, '1.5.0')).toEqual([expect.stringMatching(/^"Verify SSL" is off.*Desktop App\.$/)]);
    expect(getExtensionTransportWarnings({ followRedirects: false }, '1.4.0')).toEqual([expect.stringContaining('1.5.0')]);
    expect(getExtensionTransportWarnings({ followRedirects: false, timeout: 5 }, '1.5.0')).toEqual([]);
    expect(getBrowserTransportWarnings({ headers: {}, verifySsl: false })[0]).not.toContain('Extension');
    vi.unstubAllGlobals();
  });
});
