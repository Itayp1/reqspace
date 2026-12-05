import http from 'http';
import { test, expect, API_URL } from '../fixtures';
import { apiAsAdmin } from '../helpers';

const pw = (s: string) => Buffer.from(s).toString('base64');

// Starts a 100 MB upload to `path`, sends only 10 bytes and never finishes it.
// Resolves with the status the server answers, or 'no response' after `ms`.
function stalledUpload(path: string, ms = 5000): Promise<number | 'no response'> {
  const url = new URL(API_URL);
  return new Promise(resolve => {
    const req = http.request({
      host: url.hostname,
      port: url.port,
      path,
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(100 * 1024 * 1024) },
    });
    const timer = setTimeout(() => { resolve('no response'); req.destroy(); }, ms);
    req.on('response', res => { clearTimeout(timer); res.resume(); resolve(res.statusCode ?? 'no response'); req.destroy(); });
    req.on('error', () => { clearTimeout(timer); resolve('no response'); });
    req.write(Buffer.alloc(10));
  });
}

test.describe('System import is read only for a superadmin (SEC09)', () => {
  test.use({ allowFpErrors: [/system\/import responded 401/] });

  test('an anonymous 100 MB upload is refused with 401 without its body being read', async () => {
    const status = await stalledUpload('/api/admin/system/import?mode=merge');
    expect(status).toBe(401);
  });

  test('a superadmin backup upload is still read and previewed', async () => {
    const admin = await apiAsAdmin();
    const exp = await admin.post('/api/admin/system/export', { data: { password: 'backup-pass-1' } });
    expect(exp.status()).toBe(200);
    const file = await exp.body();
    const prev = await admin.post('/api/admin/system/import/preview?mode=merge', {
      data: file,
      headers: { 'content-type': 'application/octet-stream', 'x-transfer-password': pw('backup-pass-1') },
    });
    expect(prev.status()).toBe(200);
    expect((await prev.json()).counts.users).toBeGreaterThan(0);
  });
});
