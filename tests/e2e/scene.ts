import { expect, type Page } from './fixtures';
import { pickOption, registerUser } from './helpers';
import { createHash } from 'crypto';

/** Routes https://mock.test/** (answers CORS too) and records what the browser actually sent. */
export async function mockServer(page: Page) {
  const seen: Array<{ url: string; method: string; headers: Record<string, string>; body: string | null }> = [];
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  await page.route('https://mock.test/**', async (route) => {
    const r = route.request();
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    seen.push({ url: r.url(), method: r.method(), headers: r.headers(), body: r.postData() });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}', headers: cors });
  });
  return seen;
}

/** Registers a user, creates collection "Col" with one request "Req" (fields from `request`), opens it. */
export async function scene(page: Page, request: Record<string, unknown> = {}, env?: Array<Record<string, unknown>>) {
  // The dev server only accepts the Origin of the client port.
  await page.route(/\/api\//, async (route) => { try { const res = await route.fetch({ headers: { ...route.request().headers(), origin: new URL(page.url()).origin } }); await route.fulfill({ response: res }); } catch { /* page closed */ } });
  await registerUser(page, 'repro');
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const list = Array.isArray(wsList) ? wsList : wsList.workspaces;
  const ws = list.find((w: any) => w.isPersonal) ?? list[0];
  const wsId = ws.id ?? ws._id;
  const col = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Col' } })).json();
  const colId = col.id ?? col._id;
  // Script allowed hosts: scenes call mock.test and the app's own origin from scripts, so those are on the list.
  for (const host of ['mock.test', new URL(page.url()).host]) await page.request.post(`/api/workspaces/${wsId}/script-hosts`, { data: { host, source: 'manual' } });
  const r = await page.request.post(`/api/collections/${colId}/requests`, { data: { name: 'Req', method: 'GET', url: 'https://mock.test/x', ...request } });
  expect(r.ok(), 'create request ' + (await r.text())).toBeTruthy();
  const reqId = (await r.json())._id;
  if (env) {
    const e = await page.request.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'EnvA', variables: env } });
    expect(e.ok()).toBeTruthy();
  }
  await page.reload();
  await expect(page.getByTestId('workspace-select')).toBeVisible();
  await page.getByTestId('node-Col').click();
  await page.getByTestId('node-Req').click();
  if (env) await pickOption(page, 'env-select', 'EnvA');
  return { wsId, colId, reqId };
}

export const envVar = (key: string, val: string) => ({ key, value: val, initialValue: val, currentValue: val, enabled: true });

/**
 * Stores `data` as the file variable `key` (FILE-VARS): uploaded, then saved with the one-variable PATCH.
 * `envId` = that environment; without it, Globals. Returns the sha256.
 */
export async function fileVar(page: Page, wsId: string, key: string, data: Buffer, opts: { envId?: string; name?: string; contentType?: string; mode?: 'base64' | 'asis' } = {}) {
  const sha256 = createHash('sha256').update(data).digest('hex');
  const contentType = opts.contentType ?? 'application/octet-stream';
  const up = await page.request.put(`/api/workspaces/${wsId}/files/${sha256}`, { data, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Type': contentType } });
  expect(up.ok(), 'upload ' + (await up.text())).toBeTruthy();
  const url = opts.envId ? `/api/environments/${opts.envId}/variables` : `/api/workspaces/${wsId}/global-environment/variables`;
  const res = await page.request.patch(url, { data: { key, set: { key, enabled: true, file: { sha256, name: opts.name ?? `${key}.bin`, contentType, mode: opts.mode ?? 'base64' } } } });
  expect(res.ok(), 'file variable ' + (await res.text())).toBeTruthy();
  return sha256;
}
