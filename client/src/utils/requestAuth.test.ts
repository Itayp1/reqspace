import { describe, it, expect } from 'vitest';
import { applyRequestAuth, folderChainClosestFirst, inheritedAuthSource, resolveInheritedAuth } from './requestAuth';
import type { RequestAuth } from '../store/requestStore';
import { createHash, webcrypto } from 'node:crypto';
import { vi } from 'vitest';
import { buildWsse, isWellFormedXml, maskWssePassword, passwordDigest, wsseFaultHint, wsseReason, WSSE_NS, WSU_NS, type WsseAuth } from './wsse';
import { prepareRequest, NotSentError } from './prepareRequest';
import { cleanAuth } from './requestPayload';
import { useRequestStore } from '../store/requestStore';

const bearer: RequestAuth = { type: 'bearer', bearer: { token: 'my-super-secret-token' } };
const basic: RequestAuth = { type: 'basic', basic: { username: 'admin', password: 'password123' } };

describe('applyRequestAuth', () => {
  it('sets a Bearer header and leaves the caller free to encode a body', () => {
    const applied = applyRequestAuth({ auth: bearer, headers: {}, url: 'http://localhost/echo' });
    expect(applied.headers.Authorization).toBe('Bearer my-super-secret-token');
    expect(applied.url).toBe('http://localhost/echo');
  });

  it('uses a custom Bearer prefix and sends no header for an empty token', () => {
    const custom = applyRequestAuth({ auth: { type: 'bearer', bearer: { token: 't', prefix: 'Token' } }, headers: {}, url: 'http://x' });
    expect(custom.headers.Authorization).toBe('Token t');
    const empty = applyRequestAuth({ auth: { type: 'bearer', bearer: { token: '' } }, headers: {}, url: 'http://x' });
    expect(empty.headers.Authorization).toBeUndefined();
  });

  it('encodes Basic auth the same way the send path always has', () => {
    const applied = applyRequestAuth({ auth: basic, headers: {}, url: 'http://localhost/echo' });
    expect(applied.headers.Authorization).toBe('Basic YWRtaW46cGFzc3dvcmQxMjM=');
  });

  it('resolves variables inside the token', () => {
    const applied = applyRequestAuth({
      auth: { type: 'bearer', bearer: { token: '{{token}}' } },
      headers: {},
      url: 'http://localhost/echo',
      resolve: (value) => value.replace('{{token}}', 'from-env'),
    });
    expect(applied.headers.Authorization).toBe('Bearer from-env');
  });

  it('puts an API key on the query string when that is where it belongs', () => {
    const applied = applyRequestAuth({
      auth: { type: 'apikey', apikey: { key: 'api_key', value: 'secret', in: 'query' } },
      headers: { 'Content-Type': 'application/json' },
      url: 'http://localhost/echo',
    });
    expect(applied.headers.Authorization).toBeUndefined();
    expect(applied.headers['Content-Type']).toBe('application/json');
    expect(applied.url).toBe('http://localhost/echo?api_key=secret');
  });
});

describe('resolveInheritedAuth', () => {
  it('uses the closest folder, then its parent, then the collection', () => {
    const folders = folderChainClosestFirst('child', [
      { _id: 'root', parentFolderId: null, auth: bearer },
      { _id: 'child', parentFolderId: 'root', auth: { type: 'inherit' as const } },
    ]);
    expect(folders.map(f => f._id)).toEqual(['child', 'root']);
    expect(resolveInheritedAuth({ type: 'inherit' }, folders, { auth: basic })?.type).toBe('bearer');
  });

  it('falls through to the collection when every folder inherits', () => {
    const folders = [{ auth: { type: 'inherit' as const } }];
    expect(resolveInheritedAuth({ type: 'inherit' }, folders, { auth: basic })).toEqual(basic);
  });

  it('keeps an explicit request auth instead of walking parents', () => {
    expect(resolveInheritedAuth(basic, [{ auth: bearer }], { auth: bearer })).toEqual(basic);
  });
});

describe('inheritedAuthSource (R5-INHERIT-AUTH-SOURCE)', () => {
  it('names the folder or collection the auth comes from and what it is, without showing a literal secret', () => {
    const folders = [{ name: 'Pets', auth: { type: 'inherit' as const } }, { name: 'API', auth: { type: 'bearer' as const, bearer: { token: '{{token}}' } } }];
    expect(inheritedAuthSource(folders, { name: 'Col', auth: { type: 'basic' as const } })).toBe('Inherited from folder API · Bearer {{token}}');
    expect(inheritedAuthSource([], { name: 'Col', auth: { type: 'bearer' as const, bearer: { token: 'abc123' } } })).toBe('Inherited from collection Col · Bearer token');
    expect(inheritedAuthSource([], { name: 'Col', auth: { type: 'inherit' as const } })).toBe('Nothing to inherit: no folder or collection sets auth');
  });
});

// ── WS-Security UsernameToken (docs/plans/ws-security-spec.md) ──
const SOAP11 = 'http://schemas.xmlsoap.org/soap/envelope/';
const SOAP12 = 'http://www.w3.org/2003/05/soap-envelope';
const nonce = Uint8Array.from({ length: 16 }, (_, i) => i * 17);
const at = new Date('2026-12-30T09:22:24.123Z');
const creds: WsseAuth = { username: 'acme', password: 's3cret&<co>' };
const envelope = (header = '', ns = SOAP11) => `<?xml version="1.0" encoding="UTF-8"?>\n<!-- keep <me> -->\n<s:Envelope xmlns:s="${ns}">${header}\n  <s:Body><a><![CDATA[<x> &]]></a></s:Body>\n</s:Envelope>\n`;
const parse = (xml: string) => {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  expect(doc.querySelector('parsererror')).toBeNull();
  return doc;
};
const count = (xml: string, ns: string, name: string) => parse(xml).getElementsByTagNameNS(ns, name).length;

describe('WS-Security digest', () => {
  const node = (n: Uint8Array, created: string, password: string) => createHash('sha1').update(Buffer.concat([Buffer.from(n), Buffer.from(created + password, 'utf8')])).digest('base64');

  it('is Base64(SHA-1(nonce bytes + created + password)), as Node computes it, also for a non-ASCII password', () => {
    for (const password of ['secret', 'סיסמה-Ünï€😀', '', 'x'.repeat(200)]) {
      expect(passwordDigest(nonce, at.toISOString(), password)).toBe(node(nonce, at.toISOString(), password));
    }
  });

  it('works without crypto.subtle (a plain http page)', () => {
    vi.stubGlobal('crypto', { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) });
    try {
      const out = buildWsse(envelope(), { ...creds, passwordType: 'digest' }, at);
      const n = Buffer.from(/<wsse:Nonce[^>]*>([^<]+)</.exec(out.xml)![1], 'base64');
      expect(n).toHaveLength(16);
      expect(out.xml).toContain(`#PasswordDigest">${node(n, at.toISOString(), creds.password)}<`);
      expect(out.xml).not.toContain('s3cret');
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('WS-Security header in the message', () => {
  for (const [version, ns, must] of [['1.1', SOAP11, '1'], ['1.2', SOAP12, 'true']] as const) {
    it(`SOAP ${version}: no Header, empty Header, another header, its own Security and token`, () => {
      for (const header of ['', '\n  <s:Header/>', '\n  <s:Header></s:Header>', '\n  <s:Header>\n    <r:Route xmlns:r="urn:r">7</r:Route>\n  </s:Header>']) {
        const body = envelope(header, ns);
        const out = buildWsse(body, creds, at, nonce);
        const doc = parse(out.xml);
        const headerEl = doc.getElementsByTagNameNS(ns, 'Header');
        expect(headerEl).toHaveLength(1);
        const security = headerEl[0].firstElementChild!;
        expect([security.namespaceURI, security.localName, security.getAttributeNS(ns, 'mustUnderstand')]).toEqual([WSSE_NS, 'Security', must]);
        expect(out.xml).toContain('<wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText">s3cret&amp;&lt;co&gt;</wsse:Password>');
        expect(out.xml).toContain('<wsu:Created>2026-12-30T09:22:24.123Z</wsu:Created>');
        // Byte for byte around the added part.
        const prefix = out.xml.slice(0, out.start), suffix = out.xml.slice(out.end);
        expect(body.startsWith(prefix.replace(/>\n$/, header.endsWith('/>') ? '' : '>'))).toBe(true);
        expect(body.endsWith(suffix.replace(/^\n *<\/s:Header>/, ''))).toBe(true);
        if (header.includes('Route')) expect(count(out.xml, 'urn:r', 'Route')).toBe(1);
      }
    });

    it(`SOAP ${version}: an existing UsernameToken is replaced, an empty Security is filled, another actor is left alone`, () => {
      const own = `\n  <s:Header>\n    <o:Security xmlns:o="${WSSE_NS}">\n      <o:UsernameToken><o:Username>?</o:Username></o:UsernameToken>\n      <u:Timestamp xmlns:u="${WSU_NS}"><u:Created>old</u:Created></u:Timestamp>\n    </o:Security>\n  </s:Header>`;
      const body = envelope(own, ns);
      const out = buildWsse(body, creds, at, nonce);
      expect(out.replaced).toBe(true);
      expect(count(out.xml, WSSE_NS, 'UsernameToken')).toBe(1);
      expect(count(out.xml, WSSE_NS, 'Security')).toBe(1);
      const from = body.indexOf('<o:UsernameToken>'), to = body.indexOf('</o:UsernameToken>') + '</o:UsernameToken>'.length;
      expect(out.xml.slice(0, out.start)).toBe(body.slice(0, from));
      expect(out.xml.slice(out.end)).toBe(body.slice(to));
      expect(out.xml).toContain('<u:Created>old</u:Created>'); // no timestamp asked for: the body's stays

      const stamped = buildWsse(body, { ...creds, timestamp: true, ttl: '60' }, at, nonce);
      expect(count(stamped.xml, WSU_NS, 'Timestamp')).toBe(1);
      expect(stamped.xml).not.toContain('old');
      expect(stamped.xml).toContain('<wsu:Expires>2026-12-30T09:23:24.123Z</wsu:Expires>');
      expect(stamped.xml.indexOf('<wsu:Timestamp')).toBeLessThan(stamped.xml.indexOf('<wsse:UsernameToken'));

      for (const empty of [`<w:Security xmlns:w="${WSSE_NS}"/>`, `<w:Security xmlns:w="${WSSE_NS}"></w:Security>`]) {
        const filled = buildWsse(envelope(`<s:Header>${empty}</s:Header>`, ns), creds, at, nonce);
        expect(count(filled.xml, WSSE_NS, 'Security')).toBe(1);
        expect(filled.xml).not.toContain('mustUnderstand');
        expect(parse(filled.xml).getElementsByTagNameNS(WSSE_NS, 'Security')[0].firstElementChild!.localName).toBe('UsernameToken');
      }
      const actor = buildWsse(envelope(`<s:Header><w:Security xmlns:w="${WSSE_NS}" s:${version === '1.1' ? 'actor' : 'role'}="urn:other"/></s:Header>`, ns), creds, at, nonce);
      expect(count(actor.xml, WSSE_NS, 'Security')).toBe(2);
    });
  }

  it('keeps a Timestamp of the body first when ours has none, and takes a default SOAP namespace and a BOM', () => {
    const kept = buildWsse(envelope(`<s:Header><w:Security xmlns:w="${WSSE_NS}"><u:Timestamp xmlns:u="${WSU_NS}"/></w:Security></s:Header>`), creds, at, nonce);
    expect(kept.xml.indexOf('<u:Timestamp')).toBeLessThan(kept.xml.indexOf('<wsse:UsernameToken'));
    const plain = `\uFEFF<Envelope xmlns="${SOAP11}"><Body/></Envelope>`;
    expect(wsseReason('raw', plain, 'u')).toBeNull();
    const out = buildWsse(plain, creds, at, nonce);
    expect(count(out.xml.slice(1), SOAP11, 'Header')).toBe(1);
    expect(parse(out.xml.slice(1)).getElementsByTagNameNS(WSSE_NS, 'Security')[0].getAttributeNS(SOAP11, 'mustUnderstand')).toBe('1');
  });

  it('leaves out the nonce only for plain text, and says why it cannot add the header', () => {
    expect(buildWsse(envelope(), { ...creds, nonce: false }, at, nonce).xml).not.toContain('Nonce');
    expect(buildWsse(envelope(), { ...creds, nonce: false, passwordType: 'digest' }, at, nonce).xml).toContain('Nonce');
    expect([wsseReason('none', '', 'u'), wsseReason('raw', '  ', 'u'), wsseReason('raw', '{"a":1}', 'u'), wsseReason('urlencoded', 'a=1', 'u'),
      wsseReason('raw', '<a/>', 'u'), wsseReason('raw', envelope().replace('</a>', ''), 'u'), wsseReason('raw', envelope(), ' ')])
      .toEqual(['noBody', 'noBody', 'notSoap', 'notSoap', 'notSoap', 'notXml', 'noUser']);
    expect(['<a x=1/>', '<a>&</a>', '<a/><b/>', '<a></b>', 'x<a/>'].map(isWellFormedXml)).toEqual([false, false, false, false, false]);
    expect(isWellFormedXml(envelope())).toBe(true);
  });

  it('masks a plain password, and reads the two sign-in faults by local name', () => {
    expect(maskWssePassword(buildWsse(envelope(), creds, at, nonce).xml)).not.toContain('s3cret');
    const fault = (code: string) => `<e:Envelope xmlns:e="${SOAP11}"><e:Body><e:Fault><faultcode>${code}</faultcode></e:Fault></e:Body></e:Envelope>`;
    expect(wsseFaultHint(fault('q:FailedAuthentication'))).toMatch(/did not accept the WS-Security sign-in/);
    expect(wsseFaultHint('<Fault><Code><Value>s:Sender</Value><Subcode><Value>wsse:MessageExpired</Value></Subcode></Code></Fault>')).toMatch(/message expired/);
    expect(wsseFaultHint(fault('soap:Server'))).toBe('');
    expect(wsseFaultHint('<a>FailedAuthentication</a>')).toBe('');
  });
});

describe('WS-Security on send', () => {
  const ctx = { folders: [], settings: {}, filePart: async () => null, binaryBody: async () => null, resolve: (t: string) => t.replace('{{user}}', 'dana').replace('{{pw}}', 'pässword') };
  const request = (auth: RequestAuth, raw = envelope()) => ({ method: 'POST', url: 'http://x.test', auth, body: { mode: 'raw' as const, rawLanguage: 'xml' as const, raw } });
  const wsse = (w: Partial<WsseAuth> = {}): RequestAuth => ({ type: 'wsse', wsse: { username: '{{user}}', password: '{{pw}}', ...w } });

  it('wire() adds it with the variables filled, a new nonce each time; the payload and the saved body stay', async () => {
    const saved = request(wsse());
    const { payload, wire, wsse: report } = await prepareRequest(saved, ctx);
    const first = (await wire()).body as string;
    const second = (await wire()).body as string;
    const nonceOf = (x: string) => /<wsse:Nonce[^>]*>([^<]+)</.exec(x)![1];
    expect(first).toContain('<wsse:Username>dana</wsse:Username>');
    expect(first).toContain('>pässword</wsse:Password>');
    expect(nonceOf(first)).not.toBe(nonceOf(second));
    expect(report.sent!.xml).toBe(second);
    expect(payload.body).toBe(envelope());
    expect(saved.body.raw).toBe(envelope());
    expect(payload.headers!.Authorization).toBeUndefined();
  });

  it('is inherited, is sent without with a note, and a bad lifetime stops the send', async () => {
    const inherited = await prepareRequest(request({ type: 'inherit' }), { ...ctx, collection: { auth: wsse() } });
    expect((await inherited.wire()).body).toContain('wsse:UsernameToken');
    const none = await prepareRequest({ method: 'GET', url: 'http://x.test', auth: wsse(), body: { mode: 'none' } }, ctx);
    await none.wire();
    expect([none.wsse.note, none.wsse.quiet]).toEqual(['Sent without the WS-Security header: this request has no body.', true]);
    const broken = await prepareRequest(request(wsse(), '<s:Envelope'), ctx);
    expect((await broken.wire()).body).toBe('<s:Envelope');
    expect(broken.wsse.note).toBe('The body is not well-formed XML. Sent anyway, without the WS-Security header.');
    const bad = await prepareRequest(request(wsse({ timestamp: true, ttl: '0' })), ctx);
    await expect(bad.wire()).rejects.toThrow(NotSentError);
  });

  it('is kept by the save payload, named when inherited, and a literal password never reaches localStorage', () => {
    const auth = wsse({ password: 'literal', username: 'bob', passwordType: 'digest', timestamp: true, ttl: '60' });
    expect(cleanAuth(auth)).toEqual(auth);
    expect(inheritedAuthSource([], { name: 'Bank SOAP', auth: wsse({ passwordType: 'digest' }) })).toBe('Inherited from collection Bank SOAP · WS-Security (digest)');
    const stored = (a: RequestAuth) => useRequestStore.persist.getOptions().partialize!({ tabs: [{ tabId: 't', auth: a, headers: [] }], activeTabId: 't' } as any) as any;
    expect(stored(auth).tabs[0].auth).toEqual({ type: 'wsse', wsse: { username: '', password: '', passwordType: 'digest', timestamp: true, ttl: '60' } });
    expect(stored(wsse({ password: 'literal' })).tabs[0].auth.wsse).toEqual({ username: '{{user}}', password: '' });
  });
});
