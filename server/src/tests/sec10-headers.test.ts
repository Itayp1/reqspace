import http from 'http';
import { loopbackServer } from './setupEnv';
import request from 'supertest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// A built client for the static-file tests; set before the app reads CLIENT_DIST_PATH.
const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'reqspace-dist-'));
fs.mkdirSync(path.join(dist, 'assets'));
fs.writeFileSync(path.join(dist, 'assets', 'index-abc123.js'), '');
fs.writeFileSync(path.join(dist, 'assets', 'worker-abc123.js'), '');
for (const f of ['handlebars.min.js', 'visualizer.js']) fs.writeFileSync(path.join(dist, f), '');
// The CSP hashes the inline script of this file at boot.
fs.copyFileSync(path.resolve(__dirname, '../../../client/index.html'), path.join(dist, 'index.html'));
process.env.CLIENT_DIST_PATH = dist;
const { app } = require('../index') as typeof import('../index');

const server = loopbackServer(app);

// The DB is not connected in jest, so 503 answers are recorded as fperrors; keep that write away from the real model.
jest.mock('../db/sql-models', () => {
  const actual = jest.requireActual('../db/sql-models');
  return { ...actual, SqlFpError: { create: jest.fn().mockResolvedValue({}) } };
});

// SEC-10: baseline CSP + HSTS. Verifies the headers directly rather than the
// exact directive strings, so this doesn't churn every time the policy is
// tightened — the point is that a real policy exists at all.
describe('SEC-10: CSP and HSTS headers', () => {
  it('sends a Content-Security-Policy that is not just default-src', async () => {
    const res = await request(server).get('/api/health');
    const csp = res.headers['content-security-policy'];
    expect(csp).toBeDefined();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain('script-src');
    expect(csp).toContain('object-src');
  });

  it('[SEC-L5] limits base, form targets and who may frame the app to itself', async () => {
    const csp = (await request(server).get('/api/health')).headers['content-security-policy'];
    for (const d of ["base-uri 'self'", "form-action 'self'", "frame-ancestors 'self'"]) expect(csp.split(';').map((s: string) => s.trim())).toContain(d);
  });

  it('[SEC-L8] lets the sandboxed visualizer frame load its two scripts, and nothing else cross-origin', async () => {
    for (const f of ['/handlebars.min.js', '/visualizer.js']) {
      const res = await request(server).get(f);
      expect(res.status).toBe(200);
      expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    }
    expect((await request(server).get('/api/health')).headers['cross-origin-resource-policy']).toBe('same-origin');
  });

  it('allows the inline theme script by hash, with no blanket unsafe-inline for scripts (RT-CSP)', async () => {
    const crypto = require('crypto');
    const html = fs.readFileSync(path.resolve(__dirname, '../../../client/index.html'), 'utf-8');
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m: RegExpMatchArray) => m[1]);
    expect(inline).toHaveLength(1);
    const hash = `'sha256-${crypto.createHash('sha256').update(inline[0]).digest('base64')}'`;
    const csp = (await request(server).get('/api/health')).headers['content-security-policy'];
    const scriptSrc = csp.split(';').map((d: string) => d.trim()).find((d: string) => d.startsWith('script-src'));
    expect(scriptSrc).toContain(hash);
    expect(scriptSrc).not.toContain("'unsafe-inline'");
  });

  it('sets Strict-Transport-Security based on NODE_ENV, captured once at boot', async () => {
    // index.ts reads process.env.NODE_ENV === 'production' once when the
    // module first loads (helmet's hsts option), so this asserts against
    // whatever this jest process actually booted as — it can't flip it
    // per-test the way a live server restarted per-deployment would.
    const isProd = process.env.NODE_ENV === 'production';
    const res = await request(server).get('/api/health');
    if (isProd) {
      expect(res.headers['strict-transport-security']).toContain('max-age=31536000');
    } else {
      expect(res.headers['strict-transport-security']).toBeUndefined();
    }
  });
});

// SEO: robots.txt must be a real text file (not the SPA's index.html) and the entry page needs its basic meta tags.
describe('SEO: robots.txt and index.html meta', () => {
  it('serves /robots.txt as text/plain, blocking the API and private routes', async () => {
    const res = await request(server).get('/robots.txt');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.text).toContain('User-agent: *');
    expect(res.text).toContain('Disallow: /api/');
    expect(res.text).toContain('Disallow: /admin');
    expect(res.text).not.toMatch(/<html/i);
  });

  it('does not answer /sitemap.xml with the SPA index.html', async () => {
    const res = await request(server).get('/sitemap.xml');
    expect(res.status).toBe(404);
  });

  it('client/index.html has description, canonical, og and twitter tags', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs'); const path = require('path');
    const html = fs.readFileSync(path.resolve(__dirname, '../../../client/index.html'), 'utf-8');
    for (const re of [/<meta name="description" content="[^"]{50,}/, /<link rel="canonical" href="https:\/\/reqspace\.aidigitalservices\.org\/"/, /property="og:title"/, /property="og:description"/, /property="og:image" content="[^"]*og-image\.png"/, /name="twitter:card"/, /name="theme-color"/]) {
      expect(html).toMatch(re);
    }
  });
});

// SEC-L4: invite and sign-up tokens in the URL must not reach the access log.
describe('SEC-L4: access log redacts credentials in the URL', () => {
  it('logs neither the invite token nor the sign-up token', async () => {
    const lines: string[] = [];
    const spy = jest.spyOn(process.stdout, 'write').mockImplementation(((chunk: any) => { lines.push(String(chunk)); return true; }) as any);
    try {
      await request(server).get('/api/invite-links/INVITE-TOKEN-SECRET-123');
      await request(server).get('/api/auth/register/verify?token=SIGNUP-JWT-SECRET-456&x=1');
    } finally {
      spy.mockRestore();
    }
    const log = lines.join('');
    expect(log).toContain('/api/invite-links/'); // the request is still logged
    expect(log).not.toContain('INVITE-TOKEN-SECRET-123');
    expect(log).not.toContain('SIGNUP-JWT-SECRET-456');
  });
});

// HTTP-BLANK: in production, upgrade-insecure-requests/HSTS on a plain-HTTP page makes the browser
// request every asset over https, which a plain-HTTP server cannot answer (blank page).
describe('HTTP-BLANK: HTTPS-only headers follow the request scheme in production', () => {
  let prodApp: any;
  let prodServer: http.Server;
  const prev = process.env.NODE_ENV;
  beforeAll(async () => {
    jest.resetModules();
    process.env.NODE_ENV = 'production';
    prodApp = require('../index').app;
    prodServer = http.createServer(prodApp);
    await new Promise<void>(resolve => prodServer.listen(0, '127.0.0.1', resolve));
  });
  afterAll(async () => {
    process.env.NODE_ENV = prev;
    await new Promise(resolve => prodServer.close(resolve));
  });

  it('sends no upgrade-insecure-requests and no HSTS on a plain-HTTP request', async () => {
    const res = await request(prodServer).get('/api/health').set('Host', '192.168.1.20:3005');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['content-security-policy']).not.toContain('upgrade-insecure-requests');
    expect(res.headers['strict-transport-security']).toBeUndefined();
  });

  it('still sends both when the request arrived over HTTPS (X-Forwarded-Proto)', async () => {
    const res = await request(prodServer).get('/api/health').set('X-Forwarded-Proto', 'https');
    expect(res.headers['content-security-policy']).toContain('upgrade-insecure-requests');
    expect(res.headers['strict-transport-security']).toContain('max-age=31536000');
  });
  it('HTTP-COOKIE: "auto" marks cookies Secure only on HTTPS requests, so login works over plain HTTP', async () => {
    const { cookieSecure } = require('../middleware/auth');
    expect(cookieSecure({ secure: false, headers: { host: '192.168.1.20:3005' } })).toBe(false);
    expect(cookieSecure({ secure: false, headers: { 'x-forwarded-proto': 'https' } })).toBe(true);
    expect(cookieSecure({ secure: true, headers: {} })).toBe(true);
  });
});

// SEC-H3: the script sandbox worker must not be able to load anything from the app.
describe('SEC-H3: the script sandbox cannot import from the API', () => {
  it('serves the worker with a CSP that allows eval and no script source', async () => {
    const worker = (await request(server).get('/assets/worker-abc123.js')).headers['content-security-policy'];
    expect(worker).toContain("connect-src 'none'; worker-src 'none'; script-src 'unsafe-eval'");
    const other = (await request(server).get('/assets/index-abc123.js')).headers['content-security-policy'];
    expect(other).not.toContain("script-src 'unsafe-eval';");
    expect(other).not.toContain("connect-src 'none'");
  });

  it('refuses /api to a request the browser marks as a script, JSON module or worker load', async () => {
    for (const dest of ['script', 'json', 'worker']) {
      expect((await request(server).get('/api/health').set('Sec-Fetch-Dest', dest)).status).toBe(403);
      expect((await request(server).get('/API/auth/me').set('Sec-Fetch-Dest', dest)).status).toBe(403);
    }
    for (const dest of ['empty', 'document']) expect((await request(server).get('/api/health').set('Sec-Fetch-Dest', dest)).status).not.toBe(403);
    expect((await request(server).get('/api/health')).status).not.toBe(403);
    // Swagger UI loads its own scripts from under /api/docs.
    expect((await request(server).get('/api/docs/swagger-initializer.js').set('Sec-Fetch-Dest', 'script')).status).not.toBe(403);
  });
});

describe('static client cache headers', () => {
  afterAll(() => fs.rmSync(dist, { recursive: true, force: true }));

  it('caches only the hashed assets as immutable', async () => {
    const asset = await request(server).get('/assets/index-abc123.js');
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    for (const url of ['/', '/index.html', '/some/route', '/assets/gone-000.js']) {
      expect((await request(server).get(url)).headers['cache-control']).toBe('public, max-age=0');
    }
  });

  // EXPLORE-R3-304: API answers carried only Express's ETag, so the browser revalidated them and a 304 reached
  // axios as an error ("Failed to load environments ... status code 304"). They are never cached.
  it('API answers are not stored by the browser, so no 304 reaches the app', async () => {
    for (const url of ['/api/health', '/api/no-such-route']) {
      expect((await request(server).get(url)).headers['cache-control']).toBe('no-store');
    }
  });
});
