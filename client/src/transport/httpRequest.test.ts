// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { BrowserTransport } from './browser';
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
