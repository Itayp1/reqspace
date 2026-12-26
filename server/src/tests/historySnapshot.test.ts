import { sanitizeRequestSnapshot } from '../utils/historySnapshot';
import { maskSecretText, maskRequest, maskRowSecrets } from '../utils/secretMasks';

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
