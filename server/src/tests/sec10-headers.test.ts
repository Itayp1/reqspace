import request from 'supertest';
import { app } from '../index';

// SEC-10: baseline CSP + HSTS. Verifies the headers directly rather than the
// exact directive strings, so this doesn't churn every time the policy is
// tightened — the point is that a real policy exists at all.
describe('SEC-10: CSP and HSTS headers', () => {
  it('sends a Content-Security-Policy that is not just default-src', async () => {
    const res = await request(app).get('/api/health');
    const csp = res.headers['content-security-policy'];
    expect(csp).toBeDefined();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain('script-src');
    expect(csp).toContain('object-src');
  });

  it('sets Strict-Transport-Security based on NODE_ENV, captured once at boot', async () => {
    // index.ts reads process.env.NODE_ENV === 'production' once when the
    // module first loads (helmet's hsts option), so this asserts against
    // whatever this jest process actually booted as — it can't flip it
    // per-test the way a live server restarted per-deployment would.
    const isProd = process.env.NODE_ENV === 'production';
    const res = await request(app).get('/api/health');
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
    const res = await request(app).get('/robots.txt');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.text).toContain('User-agent: *');
    expect(res.text).toContain('Disallow: /api/');
    expect(res.text).toContain('Disallow: /admin');
    expect(res.text).not.toMatch(/<html/i);
  });

  it('does not answer /sitemap.xml with the SPA index.html', async () => {
    const res = await request(app).get('/sitemap.xml');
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
