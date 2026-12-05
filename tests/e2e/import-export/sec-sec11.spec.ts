import { test, expect, API_URL } from '../fixtures';
import { request as pwRequest, type APIRequestContext } from '@playwright/test';

/**
 * SEC11: the chunked decoder in POST /api/requests/import/raw-http ran
 * /^\s*([0-9a-fA-F]+)[^\n]*\n/ on the rest of the body. On a long run of hex
 * digits with no newline the regex backtracks quadratically and freezes the
 * server for everyone.
 */
test.describe('SEC11: raw HTTP chunked decoding is linear', () => {
  let seq = 0;
  const ip = () => `10.${180 + (seq % 40)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

  async function newUserCtx(prefix: string): Promise<{ ctx: APIRequestContext; wsId: string }> {
    const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
    const email = `sec11_${prefix}_${Date.now()}_${seq++}@example.com`;
    const reg = await ctx.post('/api/auth/register', { data: { name: 'SEC11 User', email, password: 'password123' } });
    expect(reg.status(), 'register').toBe(201);
    const wsList = await (await ctx.get('/api/workspaces')).json();
    const ws = wsList.find((w: any) => w.isPersonal) ?? wsList[0];
    return { ctx, wsId: (ws.id ?? ws._id) as string };
  }

  test('a 400000-character chunk-size line answers quickly', async () => {
    test.setTimeout(240_000);
    const { ctx, wsId } = await newUserCtx('hostile');
    const raw = `POST /api/x HTTP/1.1\nHost: sec11.example.test\nTransfer-Encoding: chunked\n\n${'a'.repeat(400_000)}`;
    const started = Date.now();
    const res = await ctx.post('/api/requests/import/raw-http', { data: { workspaceId: wsId, raw }, timeout: 200_000 });
    const elapsed = Date.now() - started;
    expect(res.status()).toBe(200);
    expect(elapsed, 'raw-http import of a hostile chunked body').toBeLessThan(3000);
  });

  test('a valid two-chunk body still decodes', async () => {
    const { ctx, wsId } = await newUserCtx('legit');
    const raw = 'POST /api/x HTTP/1.1\nHost: sec11.example.test\nTransfer-Encoding: chunked\n\n5\nhello\n6\n world\n0\n\n';
    const res = await ctx.post('/api/requests/import/raw-http', { data: { workspaceId: wsId, raw } });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.body).toEqual({ mode: 'raw', raw: 'hello world' });
    expect(body.headers.some((h: any) => h.key.toLowerCase() === 'transfer-encoding')).toBe(false);
  });
});
