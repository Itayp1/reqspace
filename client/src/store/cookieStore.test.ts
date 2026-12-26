import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { LoadTestModal } from '../components/request/LoadTestModal';
import { useRequestStore } from './requestStore';
import { sendRequest } from '../transport';
import { scriptHostRefused } from '../utils/scripts';
import { pendingDeletes, sentDeletes, flushHistoryDeletes } from '../utils/pendingHistoryDeletes';
import { useCookieStore, cookiePathMatches, isCookieExpired } from './cookieStore';
import { normalizeRequestUrl } from '../transport';
import { checkUrl, isAppOrigin } from '../transport/url';
import { toHeaderSafeValue, getBrowserTransportWarnings } from '../transport/browser';
import { forgetSecretsOnSignOut } from '../utils/localMove';
import { rememberShareAccess, shareAccessToken } from '../utils/shareDrafts';
import { percentile, validateLoadTestConfig } from '../components/request/LoadTestModal';

vi.mock('../utils/scripts', () => ({ scriptHostRefused: vi.fn() }));
vi.mock('../transport', async (actual) => ({ ...(await actual<object>()), sendRequest: vi.fn(async () => ({ status: 200 })) }));

const base = { domain: '127.0.0.1', value: 'v', path: '/', httpOnly: false, secure: false };

describe('cookie jar matching (D12.2/D12.3)', () => {
  beforeEach(() => useCookieStore.setState({ cookies: [] }));

  it('honors Path on a segment boundary', () => {
    expect(cookiePathMatches('/admin', '/admin')).toBe(true);
    expect(cookiePathMatches('/admin', '/admin/x')).toBe(true);
    expect(cookiePathMatches('/admin', '/administrator')).toBe(false);
    expect(cookiePathMatches('/admin', '/echo')).toBe(false);
    expect(cookiePathMatches('/', '/anything')).toBe(true);
  });

  it('filters by path, Secure and expiry in the Cookie header', () => {
    useCookieStore.setState({
      cookies: [
        { id: '1', name: 'a', ...base, path: '/admin' },
        { id: '2', name: 'b', ...base, secure: true },
        { id: '3', name: 'c', ...base, expires: '2020-01-01T00:00:00Z' },
        { id: '4', name: 'd', ...base },
      ],
    });
    const get = useCookieStore.getState().getCookiesHeaderForUrl;
    expect(get('http://127.0.0.1:8811/echo')).toBe('d=v');
    expect(get('http://127.0.0.1:8811/admin/x')).toBe('a=v; d=v');
    expect(get('https://127.0.0.1/echo')).toBe('b=v; d=v');
  });

  it('ingests Set-Cookie, replacing and deleting with Max-Age=0', () => {
    const st = () => useCookieStore.getState();
    st().storeSetCookies('http://127.0.0.1:8811/x', ['sid=abc; Path=/; HttpOnly', 'pref=dark; Max-Age=3600']);
    expect(st().cookies.map(c => c.name).sort()).toEqual(['pref', 'sid']);
    expect(st().cookies.find(c => c.name === 'sid')?.httpOnly).toBe(true);
    st().storeSetCookies('http://127.0.0.1:8811/x', 'sid=new; Path=/');
    expect(st().cookies.find(c => c.name === 'sid')?.value).toBe('new');
    st().storeSetCookies('http://127.0.0.1:8811/x', 'sid=; Max-Age=0; Path=/');
    expect(st().cookies.map(c => c.name)).toEqual(['pref']);
    st().deleteAllCookies();
    expect(st().cookies).toHaveLength(0);
  });

  it('takes a Domain only when it is the responding host or a parent of it (SEC-M6)', () => {
    const st = () => useCookieStore.getState();
    const domainOf = (url: string, domain: string) => {
      st().deleteAllCookies();
      st().storeSetCookies(url, `s=1; Domain=${domain}`);
      return st().cookies[0].domain;
    };
    expect(domainOf('https://api.example.com/', '.example.com')).toBe('example.com');
    expect(domainOf('https://api.example.com/', 'API.example.com')).toBe('api.example.com');
    expect(domainOf('https://api.example.com/', 'other.com')).toBe('api.example.com');
    expect(domainOf('https://api.example.com/', 'com')).toBe('api.example.com');
    expect(domainOf('https://api.example.com/', 'ple.com')).toBe('api.example.com');
    expect(domainOf('https://api.example.com/', 'a.api.example.com')).toBe('api.example.com');
    for (const d of ['co.uk', 'com.au', 'org.il', 'ac.jp']) expect(domainOf(`https://a.shop.${d}/`, d), d).toBe(`a.shop.${d}`);
    expect(domainOf('https://a.shop.co.uk/', 'shop.co.uk')).toBe('shop.co.uk');
    expect(domainOf('https://api.web.de/', 'web.de')).toBe('web.de');
    expect(domainOf('http://10.1.2.3/', '2.3')).toBe('10.1.2.3');
    expect(domainOf('http://localhost:3000/', 'localhost')).toBe('localhost');
    st().deleteAllCookies();
  });

  it('sign-out empties the jar and the remembered share access (SEC-L7)', async () => {
    useCookieStore.getState().storeSetCookies('http://127.0.0.1/', 'sid=abc');
    rememberShareAccess('abc123', 'tok');
    localStorage.setItem('reqspace.share.abc123.seen', 'kept');
    await forgetSecretsOnSignOut();
    expect(useCookieStore.getState().cookies).toEqual([]);
    expect(shareAccessToken('abc123')).toBeNull();
    expect(localStorage.getItem('reqspace.share.abc123.seen')).toBe('kept');
  });

  it('detects expiry', () => {
    expect(isCookieExpired(undefined)).toBe(false);
    expect(isCookieExpired('2000-01-01')).toBe(true);
    expect(isCookieExpired('2999-01-01')).toBe(false);
  });
});

describe('transport helpers', () => {
  it('isAppOrigin: tells a connection aimed at the app itself (SEC-L6)', () => {
    const app = 'https://app.example.com';
    for (const u of ['https://app.example.com/api/events', 'wss://APP.example.com:443/ws', '/api/events', 'api/events']) expect(isAppOrigin(u, app), u).toBe(true);
    for (const u of ['https://other.example.com/x', 'ws://app.example.com:9999', 'http://localhost:1/x']) expect(isAppOrigin(u, app), u).toBe(false);
    expect(isAppOrigin('app.example.com/chat', app, true)).toBe(true);
    expect(isAppOrigin('other.example.com/chat', app, true)).toBe(false);
  });

  it('checkUrl: flags an invalid host, a bad port, another scheme and a missing scheme before Send', () => {
    const at = (u: string, k?: Parameters<typeof checkUrl>[1]) => { const p = checkUrl(u, k); return p && { level: p.level, kind: p.kind, bad: p.bad }; };
    expect(checkUrl('')).toBeNull();
    expect(checkUrl('https://api.example.com:8443/users?q=1')).toBeNull();
    expect(checkUrl('http://localhost:3000')).toBeNull();
    expect(checkUrl('http://[::1]:80/x')).toBeNull();
    expect(checkUrl('http://user:p@ss@api.com/x')).toBeNull();
    expect(at('https://ggdgyd.com[]/users')).toEqual({ level: 'error', kind: 'invalid', bad: 'ggdgyd.com[]' });
    expect(checkUrl('https://ggdgyd.com[]/users')?.message).toBe('This is not a valid address: https://ggdgyd.com[]/users.');
    expect(at('https://my host.com/a')).toEqual({ level: 'error', kind: 'invalid', bad: 'my host.com' });
    expect(at('https://bad%20host/a')).toEqual({ level: 'error', kind: 'invalid', bad: 'bad%20host' });
    expect(checkUrl('http://my_service:8080/x')).toBeNull();
    expect(checkUrl('https://בדיקה.co.il/x')).toBeNull();
    expect(at('https://a..com/')).toEqual({ level: 'error', kind: 'invalid', bad: 'a..com' });
    expect(at('https://api.com:70000/')).toEqual({ level: 'error', kind: 'invalid', bad: ':70000' });
    expect(at('ftp://files.example.com')).toEqual({ level: 'error', kind: 'scheme', bad: 'ftp:' });
    expect(at('api.example.com/users')).toEqual({ level: 'hint', kind: 'no-scheme', bad: undefined });
    expect(checkUrl('api.example.com/users')?.message).toBe('No http:// or https:// at the start. It will be sent as http://api.example.com/users.');
    expect(at('ggdgyd.com[]')).toEqual({ level: 'error', kind: 'invalid', bad: 'ggdgyd.com[]' });
  });

  it('checkUrl: socket and Kafka addresses follow their own rules, never the HTTP ones', () => {
    // WebSocket: ws/wss (and http/https, which browsers upgrade) are fine; no scheme cannot connect.
    expect(checkUrl('ws://localhost:8080/chat', 'WS')).toBeNull();
    expect(checkUrl('wss://echo.example.com', 'WS')).toBeNull();
    expect(checkUrl('https://echo.example.com', 'WS')).toBeNull();
    expect(checkUrl('localhost:8080', 'WS')).toMatchObject({ level: 'error', kind: 'no-scheme', message: 'Add ws:// or wss:// at the start.' });
    expect(checkUrl('wss://bad host', 'WS')).toMatchObject({ level: 'error', kind: 'invalid' });
    // HTTP refuses ws://; Socket.IO takes both.
    expect(checkUrl('ws://localhost:8080')).toMatchObject({ kind: 'scheme', bad: 'ws:' });
    expect(checkUrl('ws://localhost:3000', 'SOCKETIO')).toBeNull();
    expect(checkUrl('http://localhost:3000', 'SOCKETIO')).toBeNull();
    expect(checkUrl('kafka://localhost:9092', 'SOCKETIO')).toMatchObject({ kind: 'scheme' });
    expect(checkUrl('https://stream.example.com/events', 'SSE')).toBeNull();
    expect(checkUrl('wss://stream.example.com', 'SSE')).toMatchObject({ kind: 'scheme', bad: 'wss:', message: 'Only http:// and https:// addresses can be connected to.' });
    expect(checkUrl('ftp://x', 'WS')?.message).toBe('Only ws://, wss://, http:// and https:// addresses can be connected to.');
    // Kafka: host:port brokers, comma or space separated, kafka:// optional; never "no http://".
    expect(checkUrl('localhost:9092', 'KAFKA')).toBeNull();
    expect(checkUrl('kafka://b1:9092, b2:9093 b3.internal:19092', 'KAFKA')).toBeNull();
    expect(checkUrl('kafka://localhost:9092', 'KAFKA')).toBeNull();
    expect(checkUrl('localhost', 'KAFKA')).toMatchObject({ level: 'error', bad: 'localhost' });
    expect(checkUrl('b1:9092,b[]:9092', 'KAFKA')).toMatchObject({ bad: 'b[]', message: 'This is not a valid broker: b[]:9092. Use host:port, e.g. localhost:9092.' });
    expect(checkUrl('b1:99999', 'KAFKA')).toMatchObject({ bad: ':99999' });
    expect(checkUrl('http://b1:9092', 'KAFKA')).toMatchObject({ bad: 'http://b1:9092' });
  });

  it('rejects non-http schemes and empty URLs, defaults to http://', () => {
    expect(normalizeRequestUrl('example.com')).toBe('http://example.com');
    expect(() => normalizeRequestUrl('')).toThrow();
    expect(() => normalizeRequestUrl('ftp://x')).toThrow(/Unsupported/);
    expect(() => normalizeRequestUrl('file:///etc/passwd')).toThrow(/Unsupported/);
    expect(() => normalizeRequestUrl('javascript:alert(1)')).toThrow(/Unsupported/);
  });

  it('encodes non-Latin-1 header values as UTF-8 bytes instead of throwing', () => {
    expect(() => new Headers({ 'X-Lang': toHeaderSafeValue('שלום') })).not.toThrow();
    expect(toHeaderSafeValue('plain')).toBe('plain');
  });

  it('warns about what a browser cannot honor', () => {
    const w = getBrowserTransportWarnings({ headers: { Host: 'x', 'X-A': '1' }, verifySsl: false, localProxy: { url: 'http://p' } });
    expect(w).toHaveLength(3);
    expect(getBrowserTransportWarnings({ headers: { 'X-A': '1' }, verifySsl: true })).toHaveLength(0);
  });
});

describe('load test helpers', () => {
  it('waits for the host question once, and starts nothing after the dialog is closed (SEC-H2)', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    useRequestStore.getState().newTab();
    let answer!: (why: null) => void;
    vi.mocked(scriptHostRefused).mockImplementation(() => new Promise((r) => { answer = r; }));
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    await act(async () => root.render(createElement(LoadTestModal, { onClose: () => {} })));
    const start = document.querySelector<HTMLButtonElement>('[data-testid="load-test-start-btn"]')!;
    await act(async () => { start.click(); start.click(); });
    expect(scriptHostRefused).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
    await act(async () => answer(null));
    expect(sendRequest).not.toHaveBeenCalled();
    host.remove();
  });

  it('computes nearest-rank percentiles', () => {
    expect(percentile([], 95)).toBe(0);
    expect(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 95)).toBe(100);
    expect(percentile([5, 1, 3], 50)).toBe(3);
  });

  it('validates iterations and concurrency', () => {
    expect(validateLoadTestConfig(10, 2)).toBeNull();
    expect(validateLoadTestConfig(0, 1)).not.toBeNull();
    expect(validateLoadTestConfig(-5, 1)).not.toBeNull();
    expect(validateLoadTestConfig(NaN, 1)).not.toBeNull();
    expect(validateLoadTestConfig('', 1)).not.toBeNull();
    expect(validateLoadTestConfig(1_000_000, 1)).not.toBeNull();
    expect(validateLoadTestConfig(10, 0)).not.toBeNull();
  });
});

// UX-F-f: a deleted cookie can be put back, and a delete waiting behind an Undo toast is sent when the page goes.
describe('delete with Undo', () => {
  it('restores a deleted domain', () => {
    useCookieStore.setState({ cookies: [{ id: '1', name: 'a', ...base }, { id: '2', name: 'b', ...base, domain: 'x.test' }] });
    const removed = useCookieStore.getState().cookies.filter((c) => c.domain === 'x.test');
    useCookieStore.getState().deleteDomain('x.test');
    useCookieStore.getState().restoreCookies(removed);
    expect(useCookieStore.getState().cookies.map((c) => c.id)).toEqual(['1', '2']);
    expect(useCookieStore.getState().selectedDomain).toBe('x.test');
  });

  it('pagehide sends pending history deletes with keepalive, once', () => {
    const sent = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
    pendingDeletes.add('h1');
    window.dispatchEvent(new Event('pagehide'));
    flushHistoryDeletes();
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0]).toEqual(['/api/history/h1', expect.objectContaining({ method: 'DELETE', keepalive: true, credentials: 'include' })]);
    expect(sentDeletes.has('h1')).toBe(true);
    sent.mockRestore();
  });
});
