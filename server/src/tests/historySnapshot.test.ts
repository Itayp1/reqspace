import { sanitizeRequestSnapshot } from '../utils/historySnapshot';
import { maskHistorySnapshot, maskSecretText, maskRequest, maskRowSecrets } from '../utils/secretMasks';
import { parsePostmanCollection, toPostmanCollection } from '../utils/postmanCollection';
import { sealJson, openJson } from '../utils/fieldSecrets';

describe('sanitizeRequestSnapshot', () => {
  it('drops base64 content of form-data files but keeps name and size', () => {
    const content = Buffer.alloc(3000, 1).toString('base64');
    const out: any = sanitizeRequestSnapshot({
      method: 'POST', url: 'http://x',
      body: { _isFormData: true, items: [{ type: 'text', key: 'a', value: '1' }, { type: 'file', key: 'f', filename: 'f.bin', content }] },
    }, 1024 * 1024);
    expect(JSON.stringify(out).length).toBeLessThan(500);
    expect(out.body.items[1]).toMatchObject({ key: 'f', filename: 'f.bin', size: 3000 });
    expect(out.body.items[1].content).toBeUndefined();
    expect(out.body.items[0].value).toBe('1');
  });

  it('keeps the size of a file the client already stripped', () => {
    const out: any = sanitizeRequestSnapshot({ body: { _isFormData: true, items: [{ type: 'file', key: 'f', filename: 'f.bin', size: 9 }] } }, 1000);
    expect(out.body.items[0].size).toBe(9);
  });

  it('truncates an oversized string body with a marker', () => {
    const out: any = sanitizeRequestSnapshot({ method: 'POST', body: 'x'.repeat(5000) }, 1000);
    expect(out.body.endsWith('[truncated]')).toBe(true);
    expect(out.bodyTruncated).toBe(true);
    expect(out.body.length).toBeLessThan(1100);
  });

  it('leaves small bodies untouched', () => {
    const snap = { method: 'POST', body: 'hello' };
    expect(sanitizeRequestSnapshot(snap, 1000)).toBe(snap);
  });
});

// EXPLORE-R3-ECHOLEAK: a saved response of an echo service showed "authorization": "Bearer tok_..." on a public link.
describe('maskSecretText: credentials echoed in a response body', () => {
  it('masks authorization, cookie and api-key values and any Bearer/Basic credential, not {{variables}}', () => {
    const body = JSON.stringify({ headers: { authorization: 'Bearer tok_test_r3', cookie: 'sid=abc', 'x-api-key': 'k123', host: 'h' } });
    const out = maskSecretText(body);
    expect(out).not.toContain('tok_test_r3');
    expect(out).not.toContain('sid=abc');
    expect(out).not.toContain('k123');
    expect(out).toContain('"host":"h"');
    expect(maskSecretText('Authorization: Bearer abc.def-ghi')).not.toContain('abc.def-ghi');
    expect(maskSecretText('"authorization":"Bearer {{token}}"')).toContain('{{token}}');
    expect(maskSecretText('Pick the Basic plan')).toBe('Pick the Basic plan');
  });
});

describe('secret masks on hostile text (SEC-M2 follow-up)', () => {
  it('stays fast on repeated CDATA blocks, open tags and long runs', () => {
    const texts = [
      '<password>' + '<![CDATA[]]>'.repeat(400),
      '<password><![CDATA['.repeat(20000),
      '<password>'.repeat(50000),
      ' '.repeat(200000) + 'x',
    ];
    const start = Date.now();
    for (const t of texts) maskSecretText(t);
    for (const url of ['?'.repeat(200000), 'a'.repeat(200000)]) maskRequest({ url });
    maskRowSecrets('api_schemas', { files: 'a'.repeat(200000) });
    expect(Date.now() - start).toBeLessThan(2000);
    expect(maskSecretText('<password><![CDATA[a]]b]]></password>')).not.toContain('a]]b');
    expect(maskRequest({ url: 'http://x/?a?token=SECRET' }).url).not.toContain('SECRET');
    expect(maskRowSecrets('api_schemas', { files: '["1http://u:p@h/x"]' }).files).not.toContain('u:p');
  });
});

describe('maskHistorySnapshot: credentials in the URL and body of a History entry (SEC-L12)', () => {
  const mask = '••••••';

  it('masks literal credentials, shows the mask, and leaves headers to their sealing', () => {
    const out: any = maskHistorySnapshot({
      url: 'https://u:PWSECRET@x.test/a?access_token=URLSECRET&q=1', rawUrl: 'https://x.test/a?api_key=RAWSECRET',
      headers: { authorization: 'Bearer kept' }, body: '{"password":"BODYSECRET","name":"n"}',
    });
    expect(JSON.stringify(out)).not.toMatch(/SECRET/);
    expect(out.url).toBe(`https://${mask}@x.test/a?access_token=${mask}&q=1`);
    expect(out.body).toBe(`{"password":"${mask}","name":"n"}`);
    expect(out.headers.authorization).toBe('Bearer kept');
    expect((maskHistorySnapshot({ body: 'user=dana&password=FORMSECRET' }) as any).body).toBe(`user=dana&password=${mask}`);
    expect((maskHistorySnapshot({ body: { _isFormData: true, items: [{ key: 'token', value: 'FDSECRET' }, { key: 'a', value: 'b' }] } }) as any).body.items)
      .toEqual([{ key: 'token', value: mask }, { key: 'a', value: 'b' }]);
    expect((maskHistorySnapshot({ body: 'plain text' }) as any).body).toBe('plain text');
  });

  it('[UX-1230-6] the auth and headers as typed keep {{variables}}; a credential written out is masked', () => {
    const typed = { rawAuth: { type: 'bearer', bearer: { token: '{{t}}' } }, rawHeaders: [{ key: 'X-Api-Key', value: '{{k}}' }] };
    expect(maskHistorySnapshot(typed)).toEqual(typed);
    const out = JSON.stringify(maskHistorySnapshot({ rawAuth: { type: 'bearer', bearer: { token: 'LITSECRET' } }, rawHeaders: [{ key: 'X-Api-Key', value: 'LITSECRET' }] }));
    expect(out).not.toContain('LITSECRET');
  });

  it('keeps the typed body when the sent one held a credential, so {{variables}} still work on re-send', () => {
    const out: any = maskHistorySnapshot({ rawUrl: 'https://{{u}}:{{p}}@x.test/?token={{t}}', body: '{"password":"resolved","id":"7"}', rawBody: '{"password":"{{pw}}","id":"{{id}}"}' });
    expect(out).toEqual({ rawUrl: 'https://{{u}}:{{p}}@x.test/?token={{t}}', body: '{"password":"{{pw}}","id":"{{id}}"}' });
    // Nothing to hide: the resolved body stays.
    expect(maskHistorySnapshot({ body: '{"id":"7"}', rawBody: '{"id":"{{id}}"}' })).toEqual({ body: '{"id":"7"}' });
  });
});

describe('WS-Security auth (a type Postman does not have)', () => {
  const wsse = (password: string) => ({ type: 'wsse', wsse: { username: 'acme', password, passwordType: 'digest', nonce: true, timestamp: true, ttl: '60' } });
  const rows = (password: string) => toPostmanCollection(
    { _id: 'c', name: 'Bank', auth: wsse(password), variables: [] },
    [{ _id: 'f', name: 'F', auth: wsse(password), order: 0 }],
    [{ _id: 'r', name: 'R', method: 'POST', url: 'http://x.test', auth: wsse(password), order: 0, folderId: null }],
    { includeSecrets: true },
  );

  it('exports as noauth with the settings in _reqspace, and imports them back', () => {
    const file = rows('literal');
    expect(file.auth).toBeUndefined();
    expect(file.item[0].auth).toEqual({ type: 'noauth' });
    expect(file.item[1].request.auth).toEqual({ type: 'noauth' });
    expect(file.item[1]._reqspace.auth).toEqual(wsse('literal'));
    const back: any = parsePostmanCollection(JSON.parse(JSON.stringify(file)));
    expect([back.auth, back.items[0].auth, back.items[1].auth]).toEqual([wsse('literal'), wsse('literal'), wsse('literal')]);
  });

  it('writes a stand-in without secrets, and a real auth block set in the file wins', () => {
    const file: any = toPostmanCollection({ name: 'B', auth: wsse('literal'), variables: [] }, [], [], { includeSecrets: false });
    expect(file._reqspace.auth.wsse.password).toBe('STRIPPED');
    expect((parsePostmanCollection(file) as any).auth.wsse.password).toBe('');
    file.auth = { type: 'basic', basic: [{ key: 'username', value: 'x' }] };
    expect((parsePostmanCollection(file) as any).auth.type).toBe('basic');
  });

  it('keeps the typed password of a History entry sealed, and masks it in saved responses', () => {
    process.env.CERT_ENCRYPTION_KEY ||= 'a'.repeat(64);
    const snapshot = maskHistorySnapshot({ headers: {}, rawAuth: wsse('literal') }) as any;
    expect(snapshot.rawAuth).toEqual(wsse('literal'));
    const stored = sealJson('historyRequest', JSON.stringify(snapshot)) as string;
    expect(stored).not.toContain('literal');
    expect(JSON.parse(openJson('historyRequest', stored) as string).rawAuth.wsse.password).toBe('literal');
    expect((maskRequest({ auth: wsse('literal') }) as any).auth.wsse.password).toBe('••••••');
    expect((maskRequest({ auth: wsse('{{pw}}') }) as any).auth.wsse.password).toBe('{{pw}}');
  });
});
