import { test, expect, API_URL, registerApi } from '../fixtures';
import { request as pwRequest, type APIRequestContext, type Page } from '@playwright/test';
import fs from 'fs';
import { createHash } from 'crypto';
import { scene, fileVar } from '../scene';
import { registerUser, treeNode, openNodeMenu, expectToast, apiAsAdmin, acceptInvites } from '../helpers';
import http from 'http';
import os from 'os';
import path from 'path';
import { type AddressInfo } from 'net';
/**
 * Import > File / OpenAPI / cURL / Raw HTTP, and the export → import round
 * trips for collections and environments.
 *
 * Collection-file import used to keep only request names: every request came
 * back as `GET https://example.com` with no folders, headers, body or
 * scripts. An environment exported from the app was detected as a collection
 * and could not be imported back at all.
 */
test.describe('Import', () => {
  const POSTMAN = {
    info: { name: 'Imported Pets', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    variable: [{ key: 'base', value: 'https://pets.example.test' }],
    item: [
      {
        name: 'Pets Folder',
        item: [
          {
            name: 'Create Pet',
            event: [{ listen: 'test', script: { exec: ['pm.test("created", () => {});'] } }],
            request: {
              method: 'POST',
              url: { raw: '{{base}}/pets', host: ['{{base}}'], path: ['pets'] },
              header: [{ key: 'X-Trace', value: 'abc' }],
              body: { mode: 'raw', raw: '{"name":"rex"}', options: { raw: { language: 'json' } } },
            },
          },
          { name: 'Inner Folder', item: [{ name: 'Delete Pet', request: { method: 'DELETE', url: '{{base}}/pets/1' } }] },
        ],
      },
      { name: 'List Pets', request: { method: 'GET', url: '{{base}}/pets?limit=5' } },
    ],
  };

  async function openImport(page: import('@playwright/test').Page) {
    await page.getByTestId('import-btn').click();
    await expect(page.getByTestId('import-submit')).toBeVisible();
  }

  test('[UI-P1-4] import source tabs stay on one row at desktop and mobile widths', async ({ page }) => {
    await registerUser(page, 'import_tabs');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      if (width < 768) await page.getByTestId('import-close').click();
      if (width < 768) await page.getByRole('button', { name: 'Open navigation menu' }).click();
      await openImport(page);
      const tops = await page.getByRole('tab').evaluateAll(els => els.filter(e => e.closest('[aria-label="Import source"]')).map(e => Math.round(e.getBoundingClientRect().top)));
      expect(tops.length).toBeGreaterThan(2);
      expect(new Set(tops).size).toBe(1);
    }
  });

  test('a Postman collection file imports with its folders, methods, URLs, headers, body and scripts', async ({ page }) => {
    await registerUser(page, 'import_file');
    await openImport(page);
    await page.getByTestId('import-file-input').setInputFiles({
      name: 'pets.postman_collection.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(POSTMAN)),
    });
    await expect(page.getByTestId('import-detected-format')).toHaveText('Postman / reqSpace collection');
    await page.getByTestId('import-submit').click();
    await expectToast(page, 'success', 'Imported 3 request(s) in 2 folder(s)');

    // The collection is opened after import; the folder tree is real.
    await expect(page.getByTestId('node-Imported Pets')).toBeVisible();
    await expect(page.getByTestId('node-List Pets')).toBeVisible();
    await treeNode(page, 'Pets Folder').click();
    await expect(page.getByTestId('node-Create Pet')).toBeVisible();
    await treeNode(page, 'Inner Folder').click();
    await expect(page.getByTestId('node-Delete Pet')).toBeVisible();

    await treeNode(page, 'Create Pet').click();
    await expect(page.getByTestId('method-select')).toHaveValue('POST');
    await expect(page.getByTestId('request-url-input')).toHaveValue('{{base}}/pets');
    await page.getByTestId('req-tab-headers').click();
    await expect(page.getByTestId('kv-key-0')).toHaveValue('X-Trace');
    await expect(page.getByTestId('kv-val-0')).toHaveValue('abc');
    await page.getByTestId('req-tab-tests').click();
    await expect(page.locator('.monaco-editor').first()).toContainText('pm.test("created"');

    await treeNode(page, 'Delete Pet').click();
    await expect(page.getByTestId('method-select')).toHaveValue('DELETE');
    await expect(page.getByTestId('request-url-input')).toHaveValue('{{base}}/pets/1');
  });

  test('an exported collection imports back as an identical copy', async ({ page }) => {
    await registerUser(page, 'import_roundtrip');
    await openImport(page);
    await page.getByTestId('import-file-input').setInputFiles({
      name: 'pets.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(POSTMAN)),
    });
    await page.getByTestId('import-submit').click();
    await expect(page.getByTestId('node-Imported Pets')).toBeVisible();

    await openNodeMenu(page, 'Imported Pets');
    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('action-menu-export').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('Imported_Pets.reqSpace_collection.json'); // whitespace only, not the letter s
    const exported = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
    expect(exported.info.schema).toContain('schema.getpostman.com');
    expect(JSON.stringify(exported)).toContain('Delete Pet');

    await openImport(page);
    await page.getByTestId('import-file-input').setInputFiles({
      name: 'roundtrip.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(exported)),
    });
    await page.getByTestId('import-submit').click();
    await expectToast(page, 'success', 'Imported 3 request(s) in 2 folder(s)');
    await expect(page.getByTestId('node-Imported Pets')).toHaveCount(1);
    await expect(page.getByTestId('node-Imported Pets (2)')).toBeVisible(); // duplicate collection names are de-duplicated
  });

  test('[EXPORT-SETTINGS] imported request settings and path variables are shown on the request', async ({ page }) => {
    await registerUser(page, 'import_settings');
    await openImport(page);
    const file = {
      info: { name: 'Settings Pets', schema: POSTMAN.info.schema },
      item: [{
        name: 'Get Pet',
        protocolProfileBehavior: { followRedirects: false },
        request: { method: 'GET', url: { raw: 'https://pets.example.test/pets/:id', variable: [{ key: 'id', value: '7' }] } },
      }],
    };
    await page.getByTestId('import-file-input').setInputFiles({
      name: 'settings.postman_collection.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)),
    });
    await page.getByTestId('import-submit').click();
    await expect(page.getByTestId('node-Get Pet')).toBeVisible();
    await treeNode(page, 'Get Pet').click();
    await expect(page.getByTestId('path-variable-id')).toHaveValue('7');
  });

  test('a pasted OpenAPI spec becomes a collection with a folder per tag', async ({ page }) => {
    await registerUser(page, 'import_openapi');
    await openImport(page);
    await page.getByTestId('import-tab-openapi').click();
    const spec = {
      openapi: '3.0.0',
      info: { title: 'Mini Store API', version: '1.0.0' },
      servers: [{ url: 'https://store.example.test/v1' }],
      paths: {
        '/orders': {
          get: { tags: ['orders'], summary: 'List orders', parameters: [{ name: 'page', in: 'query', schema: { default: 1 } }] },
          post: { tags: ['orders'], summary: 'Create order', requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { qty: { type: 'integer' } } } } } } },
        },
      },
    };
    await page.getByTestId('import-openapi-input').fill(JSON.stringify(spec, null, 2));
    await page.getByTestId('import-submit').click();
    await expect(page.getByTestId('node-Mini Store API')).toBeVisible();
    await treeNode(page, 'orders').click();
    await expect(page.getByTestId('node-List orders')).toBeVisible();
    await treeNode(page, 'Create order').click();
    await expect(page.getByTestId('method-select')).toHaveValue('POST');
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://store.example.test/v1/orders');
  });

  test('a file that is not a collection is rejected with a message', async ({ page }) => {
    await registerUser(page, 'import_bad');
    await openImport(page);
    await page.getByTestId('import-file-input').setInputFiles({
      name: 'nope.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ hello: 'world' })),
    });
    await page.getByTestId('import-submit').click();
    await expect(page.getByTestId('import-error')).toContainText(/Not a Postman\/reqSpace collection/);
  });

  test('an exported environment imports back with its variables', async ({ page }) => {
    await registerUser(page, 'import_env');
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('new-env-btn').click();
    await page.getByTestId('prompt-input').fill('Exported Env');
    await page.getByTestId('prompt-input').press('Enter');
    await page.getByTestId('add-env-var-btn').click();
    await page.getByTestId('add-var-text').click();
    await page.getByTestId('env-var-key-0').fill('apiHost');
    await page.getByTestId('env-var-initial-0').fill('https://env.example.test');
    await page.getByTestId('env-save-btn').click();
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);

    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('env-export-btn').click();
    const download = await downloadPromise;
    const exported = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
    expect(exported.values).toEqual([expect.objectContaining({ key: 'apiHost', value: 'https://env.example.test' })]);

    await openImport(page);
    await page.getByTestId('import-file-input').setInputFiles({
      name: 'env.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(exported)),
    });
    await expect(page.getByTestId('import-detected-format')).toHaveText('reqSpace environment');
    await page.getByTestId('import-submit').click();
    // Imported as a second environment under a unique name (R5-ENV-SAME-NAME), opened in its own tab with the variable.
    await expect(page.getByTestId('env-node-Exported Env')).toHaveCount(1);
    await expect(page.getByTestId('env-node-Exported Env (2)')).toHaveCount(1);
    await expect(page.getByTestId('env-var-key-0')).toHaveValue('apiHost');
  });

  test('dropping a JSON file anywhere opens Import with it, environments included', async ({ page }) => {
    await registerUser(page, 'import_drop');
    const env = { name: 'Dropped Env', values: [{ key: 'host', value: 'x', enabled: true }], _postman_variable_scope: 'environment' };
    const dt = await page.evaluateHandle((json) => {
      const d = new DataTransfer();
      d.items.add(new File([json], 'env.json', { type: 'application/json' }));
      return d;
    }, JSON.stringify(env));
    await page.dispatchEvent('main', 'drop', { dataTransfer: dt });
    await expect(page.getByTestId('import-detected-format')).toHaveText('Postman environment');
    await page.getByTestId('import-submit').click();
    await page.getByTestId('tab-environments').click();
    await expect(page.getByTestId('env-node-Dropped Env')).toHaveCount(1);
  });

  test('import shows the detected name and imports under the edited one', async ({ page }) => {
    await registerUser(page, 'import_rename');
    await openImport(page);
    await page.getByTestId('import-file-input').setInputFiles({
      name: 'c.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ info: { name: 'Original Name', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [] })),
    });
    await expect(page.getByTestId('import-name-0')).toHaveValue('Original Name');
    await page.getByTestId('import-name-0').fill('Renamed On Import');
    await page.getByTestId('import-submit').click();
    await expect(page.getByTestId('node-Renamed On Import')).toBeVisible();
    await expect(page.getByTestId('node-Original Name')).toHaveCount(0);
  });
});

test.describe('Collection, OpenAPI and WSDL import (manual-test regressions)', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]|Error parsing data file/] });

  let seq = 0;
  const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
  const ip = () => `10.${150 + (seq % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
  const idOf = (o: any) => (o.id ?? o._id) as string;

  async function anon(): Promise<APIRequestContext> {
    return pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
  }
  async function newUser(prefix: string) {
    const email = `${uniq(prefix)}@example.com`;
    const ctx = await anon();
    const res = await registerApi(ctx, { name: 'QA User', email, password: 'password123' });
    expect(res.status(), 'register').toBe(201);
    const wsList = await (await ctx.get('/api/workspaces')).json();
    const ws = wsList.find((w: any) => w.isPersonal) ?? wsList[0];
    const user = { ctx, email, wsId: idOf(ws) };
    userByEmail.set(email, user);
    return user;
  }
  type U = Awaited<ReturnType<typeof newUser>>;

  /** Login rate limit (15/15min per IP) makes UI logins unusable here: reuse the API session cookie instead. */
  const sessions = new Map<string, any[]>();
  async function loginUi(page: Page, email: string) {
    const u = userByEmail.get(email)!;
    if (!sessions.has(email)) sessions.set(email, (await u.ctx.storageState()).cookies);
    await page.context().addCookies(sessions.get(email)!);
    await page.goto('/');
    await expect(page.getByTestId('workspace-select')).toBeVisible();
  }
  const userByEmail = new Map<string, any>();


    const postman = (name: string) => ({ info: { name, schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [{ name: 'r', request: { method: 'GET', url: 'http://x.test' } }] });

    const spec = `openapi: "3.0.0"
info: { title: Sec API, version: "1" }
components:
  securitySchemes:
    bearerAuth: { type: http, scheme: bearer }
  schemas:
    User:
      type: object
      properties: { name: { type: string }, age: { type: integer } }
security: [ { bearerAuth: [] } ]
paths:
  /users:
    post:
      summary: Create user
      requestBody:
        content:
          application/json:
            schema: { $ref: '#/components/schemas/User' }
      responses: { '200': { description: ok } }
`;
    async function importOpenApiViaUi(page: Page, u: U) {
      await loginUi(page, u.email);
      await page.getByTestId('import-btn').click();
      await page.getByTestId('import-tab-openapi').click();
      await page.getByTestId('import-openapi-input').fill(spec);
      await page.getByTestId('import-submit').click();
      await expect.poll(async () => (await (await u.ctx.get(`/api/workspaces/${u.wsId}/collections`)).json()).length, {
        message: 'import error: ' + (await page.getByTestId('import-error').textContent({ timeout: 100 }).catch(() => 'none')),
        timeout: 8000,
      }).toBe(1);
      await page.waitForTimeout(1500);
      const cols = await (await u.ctx.get(`/api/workspaces/${u.wsId}/collections`)).json();
      const col = cols.find((c: any) => c.name === 'Sec API');
      expect(col).toBeTruthy();
      const reqs = await (await u.ctx.get(`/api/collections/${idOf(col)}/requests`)).json();
      return { col, reqs };
    }


  test('[L1.9] importing the same file twice yields unique collection names', async () => {
    const u = await newUser('l19');
    for (let i = 0; i < 2; i++) {
      const res = await u.ctx.post('/api/collections/import', { data: { workspaceId: u.wsId, collection: postman('Dup') } });
      expect(res.ok(), await res.text()).toBeTruthy();
    }
    const cols = await (await u.ctx.get(`/api/workspaces/${u.wsId}/collections`)).json();
    const names = cols.map((c: any) => c.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBe(2);
  });

  test('[SNAPSHOTS-EXPORT] export writes saved responses as Postman examples (item.response[]) and import restores them', async () => {
    const u = await newUser('snapexp');
    const col = await (await u.ctx.post(`/api/workspaces/${u.wsId}/collections`, { data: { name: 'SnapExp' } })).json();
    const r = await (await u.ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'Quote', method: 'POST', url: 'https://x.test/q' } })).json();
    const saved = await u.ctx.post(`/api/requests/${idOf(r)}/snapshots`, { data: {
      name: 'Happy path', description: 'USD', includeSecrets: true,
      request: { method: 'POST', url: 'https://x.test/q', headers: [{ key: 'Authorization', value: 'Bearer EXP-SECRET', enabled: true }, { key: 'X-Trace', value: 't-1', enabled: true }], body: { mode: 'raw', raw: '<a/>', rawLanguage: 'xml' } },
      response: { status: 201, statusText: 'Created', headers: { 'content-type': 'application/json' }, body: '{"price":12.5}', responseTime: 9, size: 14 },
    } });
    expect(saved.status(), await saved.text()).toBe(201);

    const exported = await (await u.ctx.get(`/api/collections/${idOf(col)}/export`)).json();
    expect(exported.item[0].response).toHaveLength(1);
    const [ex] = exported.item[0].response;
    expect(ex).toMatchObject({ name: 'Happy path', code: 201, status: 'Created', body: '{"price":12.5}' });
    expect(ex.header).toEqual([{ key: 'content-type', value: 'application/json' }]);
    expect(ex.originalRequest.method).toBe('POST');
    expect(ex.originalRequest.url.raw).toBe('https://x.test/q');
    expect(ex.originalRequest.header.find((h: any) => h.key === 'X-Trace').value).toBe('t-1');
    expect(JSON.stringify(exported)).not.toContain('EXP-SECRET'); // export without secrets masks them

    const imp = await u.ctx.post('/api/collections/import', { data: { workspaceId: u.wsId, collection: exported } });
    expect(imp.ok(), await imp.text()).toBeTruthy();
    const newReq = (await (await u.ctx.get(`/api/collections/${(await imp.json()).collectionId}/requests`)).json())[0];
    const list = (await (await u.ctx.get(`/api/workspaces/${u.wsId}/snapshots`)).json()).filter((s: any) => s.requestId === idOf(newReq));
    expect(list).toHaveLength(1);
    const rec = await (await u.ctx.get(`/api/snapshots/${idOf(list[0])}`)).json();
    expect(rec).toMatchObject({ name: 'Happy path', description: 'USD', status: 201, statusText: 'Created', secretsIncluded: false });
    expect(rec.response.body).toBe('{"price":12.5}');
    expect(rec.response.headers['content-type']).toBe('application/json');
    expect(rec.request.headers.find((h: any) => h.key === 'X-Trace').value).toBe('t-1');
    expect(rec.request.body.raw).toBe('<a/>');
  });

  test('[SNAPSHOTS-POSTMAN] Postman examples import as saved responses: at most 50 per request, bodies cut at 512 KB', async () => {
    const u = await newUser('snappm');
    const big = 'x'.repeat(600 * 1024);
    const example = (i: number) => ({
      name: `Example ${i}`, code: 200, status: 'OK',
      header: [{ key: 'Content-Type', value: 'text/plain' }],
      body: i === 0 ? big : `body ${i}`,
      originalRequest: { method: 'GET', url: { raw: 'https://pm.test/x?a=1' }, header: [{ key: 'X-From', value: 'example' }] },
    });
    const collection = { info: { name: 'PM Examples', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
      item: [{ name: 'Get X', request: { method: 'GET', url: 'https://pm.test/x' }, response: Array.from({ length: 52 }, (_, i) => example(i)) }] };
    const imp = await u.ctx.post('/api/collections/import', { data: { workspaceId: u.wsId, collection } });
    expect(imp.ok(), await imp.text()).toBeTruthy();
    const list = await (await u.ctx.get(`/api/workspaces/${u.wsId}/snapshots`)).json();
    expect(list).toHaveLength(50);
    const first = list.find((s: any) => s.name === 'Example 0');
    expect(first.bodyTruncated).toBe(true);
    const rec = await (await u.ctx.get(`/api/snapshots/${idOf(first)}`)).json();
    expect(Buffer.byteLength(rec.response.body)).toBe(512 * 1024);
    expect(rec.response.headers['Content-Type']).toBe('text/plain');
    expect(rec.request.url).toBe('https://pm.test/x?a=1');
    expect(rec.request.headers).toEqual([expect.objectContaining({ key: 'X-From', value: 'example' })]);
  });

  test('[PM-EXAMPLES] exported examples have the Postman v2.1 shape (url host/path, preview language, cookie, id) and a cut body stays marked cut', async () => {
    const u = await newUser('pmex');
    const col = await (await u.ctx.post(`/api/workspaces/${u.wsId}/collections`, { data: { name: 'PmEx' } })).json();
    const r = await (await u.ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'User', method: 'GET', url: '{{baseUrl}}/users/{{id}}?page=1', params: [{ key: 'page', value: '1', enabled: true }] } })).json();
    const snap = (url: string, ct: string, body: string, name: string) => u.ctx.post(`/api/requests/${idOf(r)}/snapshots`, { data: {
      name, request: { method: 'GET', url, params: [] },
      response: { status: 200, statusText: 'OK', headers: { 'Content-Type': ct }, body, responseTime: 5, size: Buffer.byteLength(body) },
    } });
    expect((await snap('{{baseUrl}}/users/{{id}}?page=1', 'application/json; charset=utf-8', '{"a":1}', 'json')).status()).toBe(201);
    expect((await snap('https://api.test:8443/a/{{id}}', 'text/xml', '<a/>', 'xml')).status()).toBe(201);
    expect((await snap('https://api.test/p', 'text/plain', 'y'.repeat(600 * 1024), 'cut')).status()).toBe(201);
    // The "header" auth type has no Postman name: it goes out as an API key in a header.
    const hdrAuth = { type: 'header', header: { key: 'X-Api-Key', value: 'HDR-AUTH-SECRET' } };
    const h = await (await u.ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'Hdr', method: 'GET', url: 'https://h.test/a', auth: hdrAuth } })).json();
    expect((await u.ctx.post(`/api/requests/${idOf(h)}/snapshots`, { data: { name: 'hdr', request: { method: 'GET', url: 'https://h.test/a', auth: hdrAuth },
      response: { status: 204, statusText: 'No Content', headers: {}, body: '', responseTime: 1, size: 0 } } })).status()).toBe(201);

    const exported = await (await u.ctx.get(`/api/collections/${idOf(col)}/export`)).json();
    // Valid against Postman's official Collection v2.1.0 schema (draft-07), vendored from schema.postman.com.
    const Ajv = require(path.join(__dirname, '../../../client/node_modules/ajv'));
    const ajv = new Ajv({ strict: false, allErrors: true });
    const validate = ajv.compile(JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/postman-collection-v2.1.0.schema.json'), 'utf8')));
    expect(validate(exported) ? [] : validate.errors.map((e: any) => `${e.instancePath} ${e.message}`)).toEqual([]);
    const hdrItem = exported.item.find((i: any) => i.name === 'Hdr');
    for (const a of [hdrItem.request.auth, hdrItem.response[0].originalRequest.auth]) {
      expect(a.type).toBe('apikey');
      expect(Object.fromEntries(a.apikey.map((p: any) => [p.key, p.value]))).toEqual({ key: 'X-Api-Key', value: 'STRIPPED', in: 'header' });
    }
    // Postman (and newman / postman-collection) build the URL from host/path/query, not from raw.
    expect(exported.item.find((i: any) => i.name === 'User').request.url).toMatchObject({ raw: '{{baseUrl}}/users/{{id}}?page=1', host: ['{{baseUrl}}'], path: ['users', '{{id}}'] });
    const byName = Object.fromEntries(exported.item.find((i: any) => i.name === 'User').response.map((e: any) => [e.name, e]));
    expect(byName.json).toMatchObject({ _postman_previewlanguage: 'json', cookie: [], id: expect.any(String) });
    expect(byName.json.originalRequest.url).toMatchObject({ host: ['{{baseUrl}}'], path: ['users', '{{id}}'] });
    expect(byName.xml._postman_previewlanguage).toBe('xml');
    expect(byName.xml.originalRequest.url).toMatchObject({ protocol: 'https', host: ['api', 'test'], port: '8443', path: ['a', '{{id}}'] });
    expect(byName.cut._postman_previewlanguage).toBe('text');

    // A reqSpace export imported back keeps the cut body marked as cut, with its real size.
    const imp = await u.ctx.post('/api/collections/import', { data: { workspaceId: u.wsId, collection: exported } });
    expect(imp.ok(), await imp.text()).toBeTruthy();
    const newReq = (await (await u.ctx.get(`/api/collections/${(await imp.json()).collectionId}/requests`)).json()).find((x: any) => x.name === 'User');
    const cut = (await (await u.ctx.get(`/api/workspaces/${u.wsId}/snapshots`)).json()).find((s: any) => s.requestId === idOf(newReq) && s.name === 'cut');
    expect(cut).toMatchObject({ bodyTruncated: true, responseSize: 600 * 1024 });
  });

  test('[L1.10] import dialog accepts multiple files', async ({ page }) => {
    const u = await newUser('l110');
    await loginUi(page, u.email);
    await page.getByTestId('import-btn').click();
    await expect(page.getByTestId('import-file-input')).toHaveAttribute('multiple', /.*/);
  });

  test('[L2.1] OpenAPI YAML import creates the request with servers/paths', async ({ page }) => {
    const u = await newUser('l21');
    const { reqs } = await importOpenApiViaUi(page, u);
    expect(reqs.length).toBe(1);
    expect(reqs[0].method).toBe('POST');
    expect(reqs[0].url).toContain('/users');
  });

  test('[L2.3] OpenAPI import maps securitySchemes to request auth', async ({ page }) => {
    const u = await newUser('l23');
    const { col, reqs } = await importOpenApiViaUi(page, u);
    const effective = reqs[0].auth?.type && reqs[0].auth.type !== 'none' ? reqs[0].auth : col.auth;
    expect(effective?.type).toBe('bearer');
  });

  test('[L2.4] OpenAPI import resolves $ref in requestBody into a sample body', async ({ page }) => {
    const u = await newUser('l24');
    const { reqs } = await importOpenApiViaUi(page, u);
    const raw = JSON.parse(reqs[0].body?.raw || '{}');
    expect(Object.keys(raw)).toEqual(expect.arrayContaining(['name', 'age']));
  });

  test('[L4.5] WSDL import accepts pasted/uploaded document, not just URL', async ({ page }) => {
    const u = await newUser('l45');
    await loginUi(page, u.email);
    await page.getByTestId('import-btn').click();
    await page.getByTestId('import-tab-wsdl').click();
    await expect(page.getByTestId('import-wsdl-text')).toBeVisible();
    await expect(page.getByTestId('import-wsdl-file')).toBeAttached();
  });

  test('[IMPORT-TABS-CLIP] Import tab strip fits the dialog; selected last tab scrolls into view when narrow', async ({ page }) => {
    const u = await newUser('itc');
    await loginUi(page, u.email);
    await page.getByTestId('import-btn').click();
    const strip = page.getByRole('tablist', { name: 'Import source' });
    const m = await strip.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, right: el.getBoundingClientRect().right }));
    expect(m.sw, 'tab strip must not overflow').toBeLessThanOrEqual(m.cw);
    const wsdl = (await page.getByTestId('import-tab-wsdl').boundingBox())!;
    expect(wsdl.x + wsdl.width).toBeLessThanOrEqual(m.right + 0.5);

    await page.setViewportSize({ width: 360, height: 700 });
    await page.getByTestId('import-tab-wsdl').click();
    await expect.poll(async () => {
      const b = (await page.getByTestId('import-tab-wsdl').boundingBox())!;
      const r = await strip.evaluate((el) => el.getBoundingClientRect().right);
      return b.x + b.width <= r + 0.5;
    }).toBe(true);
  });
});

// ── SEC10 (moved from sec-sec10.spec.ts) ──
{
  /**
   * SEC10: POST /api/import/wsdl handed the document to `soap`, which followed
   * every <import>/<include> location: http URLs (server-side request forgery)
   * and local files. The import must refuse every external location with 400,
   * and a self-contained WSDL must keep importing.
   */

  let seq = 0;
  const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
  const ip = () => `10.${150 + (seq % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

  async function newUser(prefix: string) {
    const email = `${uniq(prefix)}@example.com`;
    const ctx: APIRequestContext = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
    const res = await registerApi(ctx, { name: 'QA User', email, password: 'password123' });
    expect(res.status(), 'register').toBe(201);
    const wsList = await (await ctx.get('/api/workspaces')).json();
    const ws = wsList.find((w: any) => w.isPersonal) ?? wsList[0];
    return { ctx, wsId: (ws.id ?? ws._id) as string };
  }

  /** A WSDL with one operation; `schemaExtra` goes inside <types> so it is the only external hook. */
  function wsdl(schemaExtra: string) {
    return `<?xml version="1.0" encoding="UTF-8"?>
  <definitions xmlns="http://schemas.xmlsoap.org/wsdl/"
    xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
    xmlns:xsd="http://www.w3.org/2001/XMLSchema"
    xmlns:tns="urn:sec10" targetNamespace="urn:sec10" name="Sec10">
    <types>
      <xsd:schema targetNamespace="urn:sec10" elementFormDefault="qualified">
        ${schemaExtra}
        <xsd:element name="Ping">
          <xsd:complexType><xsd:sequence><xsd:element name="msg" type="xsd:string"/></xsd:sequence></xsd:complexType>
        </xsd:element>
        <xsd:element name="Pong">
          <xsd:complexType><xsd:sequence><xsd:element name="msg" type="xsd:string"/></xsd:sequence></xsd:complexType>
        </xsd:element>
      </xsd:schema>
    </types>
    <message name="PingIn"><part name="parameters" element="tns:Ping"/></message>
    <message name="PingOut"><part name="parameters" element="tns:Pong"/></message>
    <portType name="PingPort">
      <operation name="ping"><input message="tns:PingIn"/><output message="tns:PingOut"/></operation>
    </portType>
    <binding name="PingBinding" type="tns:PingPort">
      <soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
      <operation name="ping">
        <soap:operation soapAction="urn:sec10#ping"/>
        <input><soap:body use="literal"/></input>
        <output><soap:body use="literal"/></output>
      </operation>
    </binding>
    <service name="PingService">
      <port name="PingPort" binding="tns:PingBinding"><soap:address location="http://example.test/ping"/></port>
    </service>
  </definitions>`;
  }

  const OTHER_XSD = `<?xml version="1.0"?>
  <xsd:schema xmlns:xsd="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:other" elementFormDefault="qualified">
    <xsd:element name="Extra" type="xsd:string"/>
  </xsd:schema>`;

  /** A local HTTP server that counts every request it receives. */
  async function startHitServer() {
    let hits = 0;
    const server = http.createServer((_req, res) => {
      hits++;
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      res.end(OTHER_XSD);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    return {
      url: `http://127.0.0.1:${port}/other.xsd`,
      hits: () => hits,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  }

  async function collectionCount(ctx: APIRequestContext, wsId: string) {
    const res = await ctx.get(`/api/workspaces/${wsId}/collections`);
    expect(res.status(), 'list collections').toBe(200);
    return ((await res.json()) as unknown[]).length;
  }

  // ── WSDL-IMPORT: bundle import, envelope fixes, stored validation set ──
  const QUOTE_XSD = `<?xml version="1.0"?>
  <xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:quote" elementFormDefault="qualified">
    <xs:element name="GetQuote">
      <xs:complexType><xs:sequence>
        <xs:element name="symbol" type="xs:string"/>
        <xs:element name="exchange" minOccurs="0"><xs:simpleType><xs:restriction base="xs:string"><xs:enumeration value="NYSE"/><xs:enumeration value="NASDAQ"/></xs:restriction></xs:simpleType></xs:element>
      </xs:sequence></xs:complexType>
    </xs:element>
    <xs:element name="GetQuoteResponse"><xs:complexType><xs:sequence><xs:element name="price" type="xs:decimal"/></xs:sequence></xs:complexType></xs:element>
  </xs:schema>`;

  function quoteWsdl(opts: { name?: string; schemaLocation?: string; extraBindings?: string } = {}) {
    const nameAttr = opts.name === undefined ? ' name="QuoteSvc"' : opts.name ? ` name="${opts.name}"` : '';
    return `<?xml version="1.0" encoding="UTF-8"?>
  <wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/"
    xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:soap12="http://schemas.xmlsoap.org/wsdl/soap12/"
    xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:quote" targetNamespace="urn:quote"${nameAttr}>
    <wsdl:types><xs:schema targetNamespace="urn:quote:inline"><xs:import namespace="urn:quote" schemaLocation="${opts.schemaLocation ?? 'quote.xsd'}"/></xs:schema></wsdl:types>
    <wsdl:message name="GetQuoteIn"><wsdl:part name="parameters" element="q:GetQuote"/></wsdl:message>
    <wsdl:message name="GetQuoteOut"><wsdl:part name="parameters" element="q:GetQuoteResponse"/></wsdl:message>
    <wsdl:portType name="QuotePT"><wsdl:operation name="GetQuote"><wsdl:input message="q:GetQuoteIn"/><wsdl:output message="q:GetQuoteOut"/></wsdl:operation></wsdl:portType>
    <wsdl:binding name="QuoteSoap" type="q:QuotePT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
      <wsdl:operation name="GetQuote"><soap:operation soapAction="urn:quote#GetQuote"/><wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation></wsdl:binding>
    <wsdl:binding name="QuoteSoap12" type="q:QuotePT"><soap12:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
      <wsdl:operation name="GetQuote"><soap12:operation soapAction="urn:quote#GetQuote12"/><wsdl:input><soap12:body use="literal"/></wsdl:input><wsdl:output><soap12:body use="literal"/></wsdl:output></wsdl:operation></wsdl:binding>
    ${opts.extraBindings ?? ''}
    <wsdl:service name="QuoteService">
      <wsdl:port name="QuoteSoap" binding="q:QuoteSoap"><soap:address location="http://example.test/quote11"/></wsdl:port>
      <wsdl:port name="QuoteSoap12" binding="q:QuoteSoap12"><soap12:address location="http://example.test/quote12"/></wsdl:port>
    </wsdl:service>
  </wsdl:definitions>`;
  }

  const bundle = (wsdlText: string, withXsd = true) => ({
    main: 'f0',
    sourceUrl: 'https://svc.example.test/q/quote.wsdl?wsdl&token=SECRET',
    files: [
      { id: 'f0', name: 'quote.wsdl', url: 'https://svc.example.test/q/quote.wsdl?wsdl', content: wsdlText },
      ...(withXsd ? [{ id: 'f1', name: 'quote.xsd', url: 'https://svc.example.test/q/quote.xsd', content: QUOTE_XSD }] : []),
    ],
  });

  const RPC_WSDL = `<?xml version="1.0"?>
  <definitions xmlns="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xsd="http://www.w3.org/2001/XMLSchema"
    xmlns:tns="urn:rpc" targetNamespace="urn:rpc" name="RpcSvc">
    <message name="AddIn"><part name="a" type="xsd:int"/><part name="b" type="xsd:int"/></message>
    <message name="AddOut"><part name="sum" type="xsd:int"/></message>
    <portType name="CalcPT"><operation name="Add"><input message="tns:AddIn"/><output message="tns:AddOut"/></operation></portType>
    <binding name="CalcLit" type="tns:CalcPT"><soap:binding style="rpc" transport="http://schemas.xmlsoap.org/soap/http"/>
      <operation name="Add"><soap:operation soapAction="urn:add"/><input><soap:body use="literal" namespace="urn:rpc"/></input><output><soap:body use="literal" namespace="urn:rpc"/></output></operation></binding>
    <binding name="CalcEnc" type="tns:CalcPT"><soap:binding style="rpc" transport="http://schemas.xmlsoap.org/soap/http"/>
      <operation name="Add"><soap:operation soapAction="urn:add"/><input><soap:body use="encoded" namespace="urn:rpc" encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"/></input><output><soap:body use="encoded" namespace="urn:rpc"/></output></operation></binding>
    <service name="Calc"><port name="CalcLitPort" binding="tns:CalcLit"><soap:address location="http://example.test/lit"/></port>
      <port name="CalcEncPort" binding="tns:CalcEnc"><soap:address location="http://example.test/enc"/></port></service>
  </definitions>`;

  async function importBundle(u: { ctx: APIRequestContext; wsId: string }, data: object) {
    return u.ctx.post('/api/import/wsdl', { data: { workspaceId: u.wsId, ...data } });
  }
  async function collectionName(u: { ctx: APIRequestContext; wsId: string }, id: string) {
    const list = (await (await u.ctx.get(`/api/workspaces/${u.wsId}/collections`)).json()) as any[];
    return list.find((c) => (c.id ?? c._id) === id)?.name;
  }
  async function requestsOf(u: { ctx: APIRequestContext }, collectionId: string) {
    const res = await u.ctx.get(`/api/collections/${collectionId}/requests`);
    expect(res.status()).toBe(200);
    return (await res.json()) as any[];
  }

  test.describe('WSDL-IMPORT - bundle import', () => {
    test('doc/literal body is the part element QName with its namespace; SOAP 1.1 vs 1.2 envelope and headers; collection named by definitions@name', async () => {
      const u = await newUser('wsdl_bundle');
      const res = await importBundle(u, bundle(quoteWsdl()));
      expect(res.status(), await res.text()).toBe(200);
      const { collectionId } = await res.json();
      expect(await collectionName(u, collectionId)).toBe('QuoteSvc');

      const reqs = await requestsOf(u, collectionId);
      const r11 = reqs.find((r) => r.url === 'http://example.test/quote11')!;
      const r12 = reqs.find((r) => r.url === 'http://example.test/quote12')!;
      expect(r11.body.raw).toContain('xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"');
      expect(r11.body.raw).toMatch(/<(\w+):GetQuote xmlns:\1="urn:quote"/);
      expect(r11.body.raw).toMatch(/<(\w+):symbol>string<\/\1:symbol>/);
      const h11 = Object.fromEntries(r11.headers.map((h: any) => [h.key, h.value]));
      expect(h11['Content-Type']).toBe('text/xml; charset=utf-8');
      expect(h11['SOAPAction']).toBe('"urn:quote#GetQuote"');

      expect(r12.body.raw).toContain('xmlns:soapenv="http://www.w3.org/2003/05/soap-envelope"');
      const h12 = Object.fromEntries(r12.headers.map((h: any) => [h.key, h.value]));
      expect(h12['Content-Type']).toBe('application/soap+xml; charset=utf-8; action="urn:quote#GetQuote12"');
      expect(h12['SOAPAction']).toBeUndefined();
      await u.ctx.dispose();
    });

    test('[WSDL-SHARED-BINDING] ports that share one binding are one folder named by the binding (as SoapUI shows it), each operation once', async () => {
      const u = await newUser('wsdl_shared');
      // Load.0 / Load.1 / Load.2: three addresses of one binding (a load-balanced service).
      const text = quoteWsdl().replace(/<wsdl:service name="QuoteService">[\s\S]*<\/wsdl:service>/, `<wsdl:service name="QuoteService">
      <wsdl:port name="Load.0" binding="q:QuoteSoap"><soap:address location="http://a.example.test/load"/></wsdl:port>
      <wsdl:port name="Load.1" binding="q:QuoteSoap"><soap:address location="http://b.example.test/load"/></wsdl:port>
      <wsdl:port name="Load.2" binding="q:QuoteSoap"><soap:address location="http://c.example.test/load"/></wsdl:port>
    </wsdl:service>`);
      const res = await importBundle(u, bundle(text));
      expect(res.status(), await res.text()).toBe(200);
      const body = await res.json();
      expect(body.ports.map((p: any) => p.name)).toEqual(['QuoteSoap']);
      expect(body.folderCount).toBe(2);
      const reqs = await requestsOf(u, body.collectionId);
      expect(reqs.map((r) => r.name)).toEqual(['GetQuote']);
      expect(reqs[0].url).toBe('http://a.example.test/load');
      expect(reqs[0].settings.schema.operation).toBe('QuoteService/QuoteSoap#GetQuote');
      // The other addresses are named, so they are not lost.
      const note = body.warnings.map((w: any) => w.message).join('\n');
      expect(note).toContain('http://b.example.test/load');
      expect(note).toContain('http://c.example.test/load');
      await u.ctx.dispose();
    });

    test('collection name falls back to the first service name', async () => {
      const u = await newUser('wsdl_name');
      const res = await importBundle(u, bundle(quoteWsdl({ name: '' })));
      const { collectionId } = await res.json();
      expect(await collectionName(u, collectionId)).toBe('QuoteService');
      await u.ctx.dispose();
    });

    test('the import is stored as a schema the requests link to; list has no content; validation set is ETagged', async () => {
      const u = await newUser('wsdl_schema');
      const { collectionId } = await (await importBundle(u, bundle(quoteWsdl()))).json();
      const list = await (await u.ctx.get(`/api/collections/${collectionId}/schemas`)).json();
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ kind: 'wsdl', name: 'QuoteSvc' });
      expect(list[0].files).toBeUndefined();
      expect(list[0].validation).toBeUndefined();
      expect(list[0].sourceUrl).toBe('https://svc.example.test/q/quote.wsdl?wsdl');

      const reqs = await requestsOf(u, collectionId);
      const r12 = reqs.find((r) => r.url === 'http://example.test/quote12')!;
      expect(r12.settings.schema).toEqual({ id: list[0].id, operation: 'QuoteService/QuoteSoap12#GetQuote', generated: { hash: expect.stringMatching(/^[0-9a-f]{64}$/), at: expect.any(String) } });

      const vres = await u.ctx.get(`/api/schemas/${list[0].id}/validation`);
      expect(vres.status()).toBe(200);
      expect(vres.headers()['etag']).toBeTruthy();
      const set = await vres.json();
      expect(set.root).toBe('root.xsd');
      expect(Object.keys(set.files).length).toBeGreaterThan(1);
      expect(set.operations['QuoteService/QuoteSoap12#GetQuote']).toMatchObject({ soapVersion: '1.2', style: 'document', use: 'literal', inputElement: { ns: 'urn:quote', local: 'GetQuote' } });
      const again = await u.ctx.get(`/api/schemas/${list[0].id}/validation`, { headers: { 'If-None-Match': vres.headers()['etag'] } });
      expect(again.status()).toBe(304);

      // Deleting the collection removes its schemas.
      expect((await u.ctx.delete(`/api/collections/${collectionId}`)).status()).toBe(200);
      expect((await u.ctx.get(`/api/schemas/${list[0].id}/validation`)).status()).toBe(404);
      await u.ctx.dispose();
    });

    test('rpc/literal wraps the parts in <ns:op xmlns:ns=soap:body@namespace> with unqualified children; encoded bindings are warned about', async () => {
      const u = await newUser('wsdl_rpc');
      const rpc = RPC_WSDL;
      const res = await importBundle(u, { main: 'f0', files: [{ id: 'f0', name: 'rpc.wsdl', content: rpc }] });
      expect(res.status(), await res.text()).toBe(200);
      const body = await res.json();
      expect(JSON.stringify(body.warnings)).toMatch(/use=\\?"encoded\\?"/);
      const reqs = await requestsOf(u, body.collectionId);
      const lit = reqs.find((r) => r.url === 'http://example.test/lit')!;
      expect(lit.body.raw).toMatch(/<(\w+):Add xmlns:\1="urn:rpc">/);
      expect(lit.body.raw).toMatch(/<a>0</);
      expect(lit.body.raw).not.toMatch(/<\w+:a>/);
      await u.ctx.dispose();
    });

    test('a missing import answers 400 with missingImports; DOCTYPE and WSDL 2.0 are refused with clear messages', async () => {
      const u = await newUser('wsdl_errors');
      const before = await collectionCount(u.ctx, u.wsId);
      const missing = await importBundle(u, bundle(quoteWsdl(), false));
      expect(missing.status()).toBe(400);
      expect((await missing.json()).missingImports).toEqual(['quote.xsd']);

      const dtd = await importBundle(u, { main: 'f0', files: [{ id: 'f0', name: 'x.wsdl', content: `<?xml version="1.0"?><!DOCTYPE definitions [<!ENTITY a "b">]>` + quoteWsdl().replace(/^<\?xml[^>]*>/, '').replace('<wsdl:types>', '<wsdl:documentation>&a;</wsdl:documentation><wsdl:types>') }] });
      expect(dtd.status()).toBe(400);
      expect((await dtd.json()).message).toContain('DTDs are not allowed in WSDL/XSD');

      const w2 = await importBundle(u, { main: 'f0', files: [{ id: 'f0', name: 'x.wsdl', content: `<?xml version="1.0"?><description xmlns="http://www.w3.org/ns/wsdl" targetNamespace="urn:x"/>` }] });
      expect(w2.status()).toBe(400);
      expect((await w2.json()).message).toContain('WSDL 2.0');
      expect(await collectionCount(u.ctx, u.wsId)).toBe(before);
      await u.ctx.dispose();
    });

    test('an import resolved against the bundle works; one pointing outside the bundle is refused', async () => {
      const u = await newUser('wsdl_outside');
      const outside = await importBundle(u, bundle(quoteWsdl({ schemaLocation: 'http://127.0.0.1:1/not-in-bundle.xsd' })));
      expect(outside.status()).toBe(400);
      expect(JSON.stringify(await outside.json())).toContain('not-in-bundle.xsd');
      await u.ctx.dispose();
    });
  });

  test.describe('WSDL-IMPORT - Import dialog', () => {
    test('[WSDL-EXPORT] a collection file carries its WSDL: another user imports it and Validate works', async ({ page }) => {
      const author = await newUser('wsdl_export');
      const { collectionId } = await (await importBundle(author, bundle(quoteWsdl()))).json();
      const file = await (await author.ctx.get(`/api/collections/${collectionId}/export?includeSecrets=true`)).json();
      expect(file._reqspace.schemas).toHaveLength(1);

      await registerUser(page, 'wsdl_export_to');
      await page.getByTestId('import-btn').click();
      await page.getByTestId('import-file-input').setInputFiles({ name: 'quote.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
      await page.getByTestId('import-submit').click();
      await expectToast(page, 'success', 'Imported 2 request(s) in 3 folder(s)');

      for (const [parent, child] of [['QuoteSvc', 'QuoteService'], ['QuoteService', 'QuoteSoap'], ['QuoteSoap', 'GetQuote']]) {
        await expect(page.getByTestId(`node-${parent}`)).toBeVisible();
        if (!(await page.getByTestId(`node-${child}`).isVisible())) await page.getByTestId(`node-${parent}`).click();
      }
      await page.getByTestId('node-GetQuote').click({ button: 'right' });
      await page.getByTestId('context-menu-validate').click();
      await expect(page.getByTestId('validation-summary')).toContainText('Valid against QuoteSoap · GetQuote', { timeout: 30_000 });
      await author.ctx.dispose();
    });

    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    async function openWsdlTab(page: import('@playwright/test').Page) {
      await page.getByTestId('import-btn').click();
      await page.getByTestId('import-tab-wsdl').click();
    }

    test('a URL import follows the relative xsd:import in the browser and imports the collection', async ({ page }) => {
      const hits: string[] = [];
      await page.route('https://wsdl.example.test/**', async (route) => {
        const url = route.request().url();
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        hits.push(url);
        const body = url.includes('.xsd') ? QUOTE_XSD : quoteWsdl();
        return route.fulfill({ status: 200, contentType: 'text/xml', headers: cors, body });
      });
      await registerUser(page, 'wsdl_url');
      await openWsdlTab(page);
      await page.getByTestId('import-wsdl-input').fill('https://wsdl.example.test/svc/quote.wsdl?wsdl');
      await page.getByTestId('import-submit').click();
      await expectToast(page, 'success', 'Imported “QuoteSvc”: 2 requests in 3 folders');
      expect(hits.some((h) => h.endsWith('/svc/quote.xsd'))).toBe(true);
      await expect(page.getByTestId('node-QuoteSvc')).toBeVisible();
    });

    test('an uploaded WSDL lists its missing imports; adding the file by name resolves it and the import works', async ({ page }) => {
      await registerUser(page, 'wsdl_missing');
      await openWsdlTab(page);
      await page.getByTestId('import-wsdl-file').setInputFiles({ name: 'quote.wsdl', mimeType: 'text/xml', buffer: Buffer.from(quoteWsdl()) });
      const box = page.getByTestId('import-wsdl-missing');
      await expect(box).toBeVisible();
      const item = page.getByTestId('import-wsdl-missing-item');
      await expect(item).toHaveCount(1);
      await expect(item).toContainText('quote.xsd');
      await expect(item).toContainText('Missing');
      await expect(page.getByTestId('import-submit')).toBeEnabled();

      await page.getByTestId('import-wsdl-add-files').setInputFiles([
        { name: 'quote.xsd', mimeType: 'text/xml', buffer: Buffer.from(QUOTE_XSD) },
        // A real (unused) schema: a .xsd file that is not a schema is refused (R5-WSDL-XSD-SLOT).
        { name: 'stray.xsd', mimeType: 'text/xml', buffer: Buffer.from('<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"/>') },
      ]);
      await expect(item).toContainText('Added');
      await expect(page.getByTestId('import-wsdl-extra')).toContainText('stray.xsd');
      await page.getByTestId('import-submit').click();
      await expectToast(page, 'success', 'Imported “QuoteSvc”');
      await expect(page.getByTestId('node-QuoteSvc')).toBeVisible();
    });

    test('warnings (encoded binding, skipped HTTP port) show a result view with Open collection', async ({ page }) => {
      await registerUser(page, 'wsdl_warn');
      await openWsdlTab(page);
      const wsdl = RPC_WSDL.replace('</service>', '<port name="CalcHttp" binding="tns:CalcHttpB"><http:address location="http://example.test/h"/></port></service>')
        .replace('<service name="Calc">', '<binding name="CalcHttpB" type="tns:CalcPT"><http:binding verb="GET"/></binding><service name="Calc">')
        .replace('xmlns:tns="urn:rpc"', 'xmlns:tns="urn:rpc" xmlns:http="http://schemas.xmlsoap.org/wsdl/http/"');
      await page.getByTestId('import-wsdl-text').fill(wsdl);
      await page.getByTestId('import-submit').click();
      await expect(page.getByTestId('import-wsdl-result')).toContainText('Imported “RpcSvc”');
      const warnings = page.getByTestId('import-wsdl-warnings');
      await expect(warnings).toContainText('use="encoded"');
      await expect(warnings).toContainText('CalcHttp');
      await page.getByTestId('import-open-collection').click();
      await expect(page.getByTestId('node-RpcSvc')).toBeVisible();
      // R6-IMPORT-REVEAL: the new collection is expanded (its requests show) and scrolled into the tree.
      await expect(page.locator('[data-testid="node-container"][data-node-id]').filter({ has: page.getByTestId('node-RpcSvc') })).toHaveAttribute('data-open', 'true');
    });
  });

  /**
   * WSDL-DEEP: a WSDL whose schema imports an XSD that imports another XSD (and every other shape a real service
   * publishes). Each variation is imported through the API, then the stored validation set is compiled and run with
   * the same xmllint (WASM) the browser uses: a valid body must pass, and a broken one (often broken in a type that
   * lives several files deep) must be reported on the right line.
   */
  test.describe('WSDL-DEEP - WSDL -> XSD -> XSD chains, every shape', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { validateXML } = require(path.join(__dirname, '../../../client/node_modules/xmllint-wasm/index-node.js'));
    const XSN = 'http://www.w3.org/2001/XMLSchema';
    const dwsdl = (o: { types?: string; imports?: string; parts?: string; style?: 'document' | 'rpc'; bodyNs?: string } = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="${XSN}" xmlns:tns="urn:main" xmlns:a="urn:a" xmlns:b="urn:b" xmlns:c="urn:c" targetNamespace="urn:main" name="Deep">
  ${o.imports ?? ''}
  <wsdl:types>${o.types ?? ''}</wsdl:types>
  <wsdl:message name="In">${o.parts ?? '<wsdl:part name="parameters" element="a:Order"/>'}</wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="Submit"><wsdl:input message="tns:In"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="B" type="tns:PT"><soap:binding style="${o.style ?? 'document'}" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="Submit"><soap:operation soapAction="urn:submit"/><wsdl:input><soap:body use="literal"${o.bodyNs ? ` namespace="${o.bodyNs}"` : ''}/></wsdl:input></wsdl:operation></wsdl:binding>
  <wsdl:service name="S"><wsdl:port name="P" binding="tns:B"><soap:address location="http://example.test/s"/></wsdl:port></wsdl:service>
</wsdl:definitions>`;
    const xsd = (tns: string | null, body: string) => `<?xml version="1.0"?>
<xs:schema xmlns:xs="${XSN}"${tns ? ` targetNamespace="${tns}" xmlns:t="${tns}"` : ''} xmlns:a="urn:a" xmlns:b="urn:b" xmlns:c="urn:c" xmlns:d="urn:d" elementFormDefault="qualified">
${body}
</xs:schema>`;
    const C_XSD = xsd('urn:c', '<xs:simpleType name="Status"><xs:restriction base="xs:string"><xs:enumeration value="NEW"/><xs:enumeration value="DONE"/></xs:restriction></xs:simpleType>');
    const D_XSD = xsd('urn:d', '<xs:simpleType name="Note"><xs:restriction base="xs:string"><xs:maxLength value="5"/></xs:restriction></xs:simpleType>');
    const B_XSD = (cLoc: string, dLoc?: string) => xsd('urn:b', `<xs:import namespace="urn:c" schemaLocation="${cLoc}"/>${dLoc ? `<xs:import namespace="urn:d" schemaLocation="${dLoc}"/>` : ''}
<xs:complexType name="OrderType"><xs:sequence><xs:element name="id" type="xs:string"/><xs:element name="status" type="c:Status"/>${dLoc ? '<xs:element name="note" type="d:Note" minOccurs="0"/>' : ''}</xs:sequence></xs:complexType>`);
    const A_XSD = (bLoc: string) => xsd('urn:a', `<xs:import namespace="urn:b" schemaLocation="${bLoc}"/><xs:element name="Order" type="b:OrderType"/>`);
    const IMPORT_A = (loc: string) => `<xs:schema targetNamespace="urn:main"><xs:import namespace="urn:a" schemaLocation="${loc}"/></xs:schema>`;
    // Body lines: 1 Envelope, 2 Header, 3 Body, 4 payload start, 5.. children
    const ORDER = (id: string, status: string, note?: string) => `    <a:Order xmlns:a="urn:a" xmlns:b="urn:b">\n      <b:id>${id}</b:id>\n      <b:status>${status}</b:status>${note !== undefined ? `\n      <b:note>${note}</b:note>` : ''}\n    </a:Order>`;
    const SWAPPED = '    <a:Order xmlns:a="urn:a" xmlns:b="urn:b">\n      <b:status>NEW</b:status>\n      <b:id>1</b:id>\n    </a:Order>';
    const ENUM = { payload: ORDER('1', 'BAD'), msg: /not an element of the set/, line: 6 };
    const ORDERING = { payload: SWAPPED, msg: /status': This element is not expected/, line: 5 };
    const WRONG_NS = { payload: ORDER('1', 'NEW').replace(/b:id/g, 'a:id'), msg: /\{urn:a\}id': This element is not expected/, line: 5 };
    const DEEP_FACET = { payload: ORDER('1', 'NEW', 'toolongnote'), msg: /maxLength/, line: 7 };

    type V = { name: string; files: { id: string; name: string; url?: string; content: string }[]; valid: string; bad?: { payload: string; msg: RegExp; line: number }[]; op?: string; body?: RegExp };
    const at = (base: string | null, list: [string, string][]) => list.map(([p, content], i) => ({
      id: `f${i}`, name: p.split('/').pop()!.split('?')[0], ...(base ? { url: new URL(p, base).href } : {}), content,
    }));
    const B = 'https://deep.example.test/svc/';

    async function check(v: V) {
      const u = await newUser('wsdl_deep');
      const res = await importBundle(u, { main: 'f0', files: v.files });
      expect(res.status(), `${v.name}: ${await res.text()}`).toBe(200);
      const { collectionId } = await res.json();
      if (v.body) {
        const reqs = await requestsOf(u, collectionId);
        expect(reqs[0].body.raw, v.name).toMatch(v.body);
      }
      const [schema] = await (await u.ctx.get(`/api/collections/${collectionId}/schemas`)).json();
      const set = await (await u.ctx.get(`/api/schemas/${schema.id}/validation`)).json();
      const run = async (payload: string) => {
        // xmllint-wasm rejects (instead of resolving) when the schema itself does not compile
        const r = await validateXML({
          xml: [{ fileName: 'payload.xml', contents: '\n\n\n' + payload }],
          schema: [{ fileName: set.root, contents: set.files[set.root] }],
          preload: Object.entries(set.files).filter(([n]) => n !== set.root).map(([fileName, contents]) => ({ fileName, contents })),
        }).catch((e: Error) => ({ valid: false, errors: [{ rawMessage: `schema did not compile: ${e.message}` }] }));
        return { valid: r.valid as boolean, errors: (r.errors as { rawMessage: string }[]).map((e) => e.rawMessage) };
      };
      const ok = await run(v.valid);
      expect(ok.errors, `${v.name}: the valid body must pass`).toEqual([]);
      for (const b of v.bad ?? []) {
        const r = await run(b.payload);
        expect(r.valid, `${v.name}: ${b.msg} must be reported`).toBe(false);
        const hit = r.errors.find((e) => b.msg.test(e));
        expect(hit, `${v.name}: ${JSON.stringify(r.errors)}`).toBeTruthy();
        expect(hit!, v.name).toMatch(new RegExp(`^payload\\.xml:${b.line}:`));
      }
      await u.ctx.dispose();
    }

    const variations: V[] = [
      { name: 'URL: 4 levels wsdl -> xsd/a.xsd -> ../common/b.xsd -> ./c.xsd + sub/d.xsd', files: at(B, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('xsd/a.xsd') })], ['xsd/a.xsd', A_XSD('../common/b.xsd')],
        ['common/b.xsd', B_XSD('./c.xsd', 'sub/d.xsd')], ['common/c.xsd', C_XSD], ['common/sub/d.xsd', D_XSD],
      ]), valid: ORDER('1', 'NEW', 'hi'), bad: [ENUM, ORDERING, WRONG_NS, DEEP_FACET], body: /<(ns\d):Order xmlns:\1="urn:a"[^>]*>\s*<(ns\d):id>/ },
      { name: 'upload: the same 4 levels matched by file name', files: at(null, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('xsd/a.xsd') })], ['xsd/a.xsd', A_XSD('../common/b.xsd')],
        ['common/b.xsd', B_XSD('./c.xsd', 'sub/d.xsd')], ['common/c.xsd', C_XSD], ['common/sub/d.xsd', D_XSD],
      ]), valid: ORDER('1', 'NEW', 'hi'), bad: [ENUM, DEEP_FACET] },
      { name: 'include chain a -> a2 -> inc/a3 (one namespace)', files: at(B, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('a.xsd') })],
        ['a.xsd', xsd('urn:a', '<xs:include schemaLocation="a2.xsd"/><xs:element name="Order" type="t:OrderType"/>')],
        ['a2.xsd', xsd('urn:a', '<xs:include schemaLocation="inc/a3.xsd"/>')],
        ['inc/a3.xsd', xsd('urn:a', '<xs:import namespace="urn:c" schemaLocation="../c.xsd"/><xs:complexType name="OrderType"><xs:sequence><xs:element name="id" type="xs:string"/><xs:element name="status" type="c:Status"/></xs:sequence></xs:complexType>')],
        ['c.xsd', C_XSD],
      ]), valid: ORDER('1', 'NEW').replace(/b:/g, 'a:'), bad: [{ ...ENUM, payload: ORDER('1', 'BAD').replace(/b:/g, 'a:') }] },
      { name: 'mixed: include -> import -> include -> import', files: at(B, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('a.xsd') })],
        ['a.xsd', xsd('urn:a', '<xs:include schemaLocation="a-types.xsd"/>')],
        ['a-types.xsd', xsd('urn:a', '<xs:import namespace="urn:b" schemaLocation="b/b.xsd"/><xs:element name="Order" type="b:OrderType"/>')],
        ['b/b.xsd', xsd('urn:b', '<xs:include schemaLocation="b-types.xsd"/>')],
        ['b/b-types.xsd', xsd('urn:b', '<xs:import namespace="urn:c" schemaLocation="../c.xsd"/><xs:complexType name="OrderType"><xs:sequence><xs:element name="id" type="xs:string"/><xs:element name="status" type="c:Status"/></xs:sequence></xs:complexType>')],
        ['c.xsd', C_XSD],
      ]), valid: ORDER('1', 'NEW'), bad: [ENUM, ORDERING] },
      { name: 'chameleon include (included schema has no targetNamespace)', files: at(B, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('a.xsd') })],
        ['a.xsd', xsd('urn:a', '<xs:include schemaLocation="cham.xsd"/><xs:element name="Order" type="t:OrderType"/>')],
        ['cham.xsd', xsd(null, '<xs:complexType name="OrderType"><xs:sequence><xs:element name="id" type="xs:string"/><xs:element name="status" type="Status"/></xs:sequence></xs:complexType><xs:simpleType name="Status"><xs:restriction base="xs:string"><xs:enumeration value="NEW"/></xs:restriction></xs:simpleType>')],
      ]), valid: ORDER('1', 'NEW').replace(/b:/g, 'a:'), bad: [{ ...ENUM, payload: ORDER('1', 'BAD').replace(/b:/g, 'a:') }] },
      { name: 'URL: same file name types.xsd in v1/ and v2/', files: at(B, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('a.xsd') })],
        ['a.xsd', A_XSD('v1/types.xsd')], ['v1/types.xsd', B_XSD('../v2/types.xsd')], ['v2/types.xsd', C_XSD],
      ]), valid: ORDER('1', 'NEW'), bad: [ENUM] },
      { name: 'diamond: inline imports a and c, a imports b and ./c, b imports c', files: at(B, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('a.xsd') + '<xs:schema targetNamespace="urn:x"><xs:import namespace="urn:c" schemaLocation="c.xsd"/></xs:schema>' })],
        ['a.xsd', xsd('urn:a', '<xs:import namespace="urn:b" schemaLocation="b.xsd"/><xs:import namespace="urn:c" schemaLocation="./c.xsd"/><xs:element name="Order" type="b:OrderType"/>')],
        ['b.xsd', B_XSD('c.xsd')], ['c.xsd', C_XSD],
      ]), valid: ORDER('1', 'NEW'), bad: [ENUM] },
      { name: 'circular imports a -> b -> a', files: at(B, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('a.xsd') })], ['a.xsd', A_XSD('b.xsd')],
        ['b.xsd', xsd('urn:b', '<xs:import namespace="urn:a" schemaLocation="a.xsd"/><xs:import namespace="urn:c" schemaLocation="c.xsd"/><xs:complexType name="OrderType"><xs:sequence><xs:element name="id" type="xs:string"/><xs:element name="status" type="c:Status"/></xs:sequence></xs:complexType>')],
        ['c.xsd', C_XSD],
      ]), valid: ORDER('1', 'NEW'), bad: [ENUM] },
      { name: 'circular includes a <-> a2', files: at(B, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('a.xsd') })],
        ['a.xsd', xsd('urn:a', '<xs:include schemaLocation="a2.xsd"/><xs:element name="Order" type="t:OrderType"/>')],
        ['a2.xsd', xsd('urn:a', '<xs:include schemaLocation="a.xsd"/><xs:complexType name="OrderType"><xs:sequence><xs:element name="id" type="xs:int"/></xs:sequence></xs:complexType>')],
      ]), valid: '    <a:Order xmlns:a="urn:a">\n      <a:id>1</a:id>\n    </a:Order>', bad: [{ payload: '    <a:Order xmlns:a="urn:a">\n      <a:id>x</a:id>\n    </a:Order>', msg: /not a valid value/, line: 5 }] },
      { name: 'namespace-only xs:import (no schemaLocation) of another inline schema', files: at(B, [
        ['main.wsdl', dwsdl({ types: '<xs:schema targetNamespace="urn:b" elementFormDefault="qualified"><xs:import namespace="urn:c" schemaLocation="c.xsd"/><xs:complexType name="OrderType"><xs:sequence><xs:element name="id" type="xs:string"/><xs:element name="status" type="c:Status"/></xs:sequence></xs:complexType></xs:schema><xs:schema targetNamespace="urn:a" elementFormDefault="qualified"><xs:import namespace="urn:b"/><xs:element name="Order" type="b:OrderType"/></xs:schema>' })],
        ['c.xsd', C_XSD],
      ]), valid: ORDER('1', 'NEW'), bad: [ENUM] },
      { name: 'namespace-only xs:import inside an external xsd, satisfied by a file imported elsewhere', files: at(B, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('a.xsd') + '<xs:schema targetNamespace="urn:y"><xs:import namespace="urn:b" schemaLocation="b.xsd"/></xs:schema>' })],
        ['a.xsd', xsd('urn:a', '<xs:import namespace="urn:b"/><xs:element name="Order" type="b:OrderType"/>')],
        ['b.xsd', B_XSD('c.xsd')], ['c.xsd', C_XSD],
      ]), valid: ORDER('1', 'NEW'), bad: [ENUM] },
      { name: 'wsdl:import of defs/types.wsdl whose types import ../xsd/a.xsd -> b -> c', files: at(B, [
        ['main.wsdl', dwsdl({ imports: '<wsdl:import namespace="urn:types" location="defs/types.wsdl"/>' })],
        ['defs/types.wsdl', `<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:xs="${XSN}" targetNamespace="urn:types"><wsdl:types>${IMPORT_A('../xsd/a.xsd')}</wsdl:types></wsdl:definitions>`],
        ['xsd/a.xsd', A_XSD('b.xsd')], ['xsd/b.xsd', B_XSD('c.xsd')], ['xsd/c.xsd', C_XSD],
      ]), valid: ORDER('1', 'NEW'), bad: [ENUM] },
      { name: 'absolute http(s) schemaLocations on other hosts', files: at(B, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('https://other.example.test/x/a.xsd') })],
        ['https://other.example.test/x/a.xsd', A_XSD('http://third.example.test/b.xsd')],
        ['http://third.example.test/b.xsd', B_XSD('c.xsd')], ['http://third.example.test/c.xsd', C_XSD],
      ]), valid: ORDER('1', 'NEW'), bad: [ENUM] },
      { name: 'query-string locations (?wsdl, ?xsd=1, svc?xsd=2, ?xsd=3), all named "svc"', files: [
        { id: 'f0', name: 'svc', url: 'https://deep.example.test/svc?wsdl', content: dwsdl({ types: IMPORT_A('https://deep.example.test/svc?xsd=1') }) },
        { id: 'f1', name: 'svc', url: 'https://deep.example.test/svc?xsd=1', content: A_XSD('svc?xsd=2') },
        { id: 'f2', name: 'svc', url: 'https://deep.example.test/svc?xsd=2', content: B_XSD('?xsd=3') },
        { id: 'f3', name: 'svc', url: 'https://deep.example.test/svc?xsd=3', content: C_XSD },
      ], valid: ORDER('1', 'NEW'), bad: [ENUM] },
      { name: 'upload: case differences and ?query / #fragment in locations', files: at(null, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('XSD/A.XSD?v=2') })], ['a.xsd', A_XSD('B.xsd#frag')], ['b.xsd', B_XSD('c.XSD')], ['c.xsd', C_XSD],
      ]), valid: ORDER('1', 'NEW'), bad: [ENUM] },
      { name: 'UTF-8 BOM at the start of every file', files: at(B, [
        ['main.wsdl', '\uFEFF' + dwsdl({ types: IMPORT_A('a.xsd') })], ['a.xsd', '\uFEFF' + A_XSD('b.xsd')], ['b.xsd', '\uFEFF' + B_XSD('c.xsd')], ['c.xsd', '\uFEFF' + C_XSD],
      ]), valid: ORDER('1', 'NEW'), bad: [ENUM] },
      { name: 'xs:redefine of a base schema that imports c', files: at(B, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('a.xsd') })], ['a.xsd', A_XSD('b.xsd')],
        ['b.xsd', xsd('urn:b', '<xs:redefine schemaLocation="b-base.xsd"><xs:complexType name="OrderType"><xs:complexContent><xs:extension base="t:OrderType"><xs:sequence><xs:element name="extra" type="xs:string" minOccurs="0"/></xs:sequence></xs:extension></xs:complexContent></xs:complexType></xs:redefine>')],
        ['b-base.xsd', B_XSD('c.xsd')], ['c.xsd', C_XSD],
      ]), valid: ORDER('1', 'NEW'), bad: [ENUM] },
      { name: 'rpc/literal: type parts from b.xsd and c.xsd plus an element part', files: at(B, [
        ['main.wsdl', dwsdl({ style: 'rpc', bodyNs: 'urn:rpcop', types: IMPORT_A('a.xsd'), parts: '<wsdl:part name="order" type="b:OrderType"/><wsdl:part name="st" type="c:Status"/><wsdl:part name="o2" element="a:Order"/>' })],
        ['a.xsd', A_XSD('b.xsd')], ['b.xsd', B_XSD('c.xsd')], ['c.xsd', C_XSD],
      ]), op: 'P#Submit',
      valid: '    <r:Submit xmlns:r="urn:rpcop" xmlns:a="urn:a" xmlns:b="urn:b">\n      <order><b:id>1</b:id><b:status>NEW</b:status></order>\n      <st>DONE</st>\n      <a:Order><b:id>1</b:id><b:status>NEW</b:status></a:Order>\n    </r:Submit>',
      bad: [{ payload: '    <r:Submit xmlns:r="urn:rpcop" xmlns:a="urn:a" xmlns:b="urn:b">\n      <order><b:id>1</b:id><b:status>NEW</b:status></order>\n      <st>NOPE</st>\n      <a:Order><b:id>1</b:id><b:status>NEW</b:status></a:Order>\n    </r:Submit>', msg: /not an element of the set/, line: 6 }],
      body: /<(ns\d):Submit [^>]*xmlns:\1="urn:rpcop"/ },
      // WSDL-NONS: a schema with no targetNamespace (here the rpc wrapper of an operation without soap:body@namespace)
      // was xs:import-ed by root.xsd without a namespace, which libxml refuses, so no body of the WSDL could be validated.
      { name: 'rpc/literal without soap:body@namespace (no-namespace wrapper) and a type from c.xsd', files: at(B, [
        ['main.wsdl', dwsdl({ style: 'rpc', types: IMPORT_A('a.xsd'), parts: '<wsdl:part name="st" type="c:Status"/>' })],
        ['a.xsd', A_XSD('b.xsd')], ['b.xsd', B_XSD('c.xsd')], ['c.xsd', C_XSD],
      ]), valid: '    <Submit>\n      <st>NEW</st>\n    </Submit>', bad: [{ payload: '    <Submit>\n      <st>X</st>\n    </Submit>', msg: /not an element of the set/, line: 5 }] },
      // WSDL-NONS-PART: a part element declared in no namespace made the soap library throw a TypeError and the import failed.
      { name: 'doc/literal part element in no namespace (inline schema includes nons.xsd, which imports c.xsd)', files: at(B, [
        ['main.wsdl', dwsdl({ types: '<xs:schema><xs:include schemaLocation="nons.xsd"/></xs:schema>', parts: '<wsdl:part name="parameters" element="Order"/>' })],
        ['nons.xsd', xsd(null, '<xs:import namespace="urn:c" schemaLocation="c.xsd"/><xs:element name="Order"><xs:complexType><xs:sequence><xs:element name="id" type="xs:int"/><xs:element name="status" type="c:Status"/></xs:sequence></xs:complexType></xs:element>').replace(' elementFormDefault="qualified"', '')],
        ['c.xsd', C_XSD],
      ]), valid: '    <Order>\n      <id>1</id>\n      <status>NEW</status>\n    </Order>', bad: [{ payload: '    <Order>\n      <id>1</id>\n      <status>NO</status>\n    </Order>', msg: /not an element of the set/, line: 6 }], body: /<Order>\s*<id>/ },
      // WSDL-SAMENS: two different files with one targetNamespace, each xs:import-ed from a different place. libxml
      // loads only the first document per namespace, so the element in the second one was "not declared".
      { name: 'two files share urn:a (a.xsd and a-more.xsd), imported separately; the part element is in the second', files: at(B, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('a.xsd') + '<xs:schema targetNamespace="urn:z"><xs:import namespace="urn:a" schemaLocation="more/a-more.xsd"/></xs:schema>', parts: '<wsdl:part name="parameters" element="a:Other"/>' })],
        ['a.xsd', A_XSD('b.xsd')], ['b.xsd', B_XSD('c.xsd')], ['c.xsd', C_XSD],
        ['more/a-more.xsd', xsd('urn:a', '<xs:import namespace="urn:c" schemaLocation="../c.xsd"/><xs:element name="Other" type="c:Status"/>')],
      ]), valid: '    <a:Other xmlns:a="urn:a">NEW</a:Other>', bad: [{ payload: '    <a:Other xmlns:a="urn:a">X</a:Other>', msg: /not an element of the set/, line: 4 }] },
      { name: 'rpc/literal on a SOAP 1.1 and a SOAP 1.2 binding of the same operation', files: at(B, [
        ['main.wsdl', dwsdl({ style: 'rpc', bodyNs: 'urn:rpcop', types: IMPORT_A('a.xsd'), parts: '<wsdl:part name="st" type="c:Status"/>' })
          .replace('<wsdl:service name="S">', `<wsdl:binding name="B12" type="tns:PT"><soap12:binding style="rpc" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="Submit"><soap12:operation soapAction="urn:submit"/><wsdl:input><soap12:body use="literal" namespace="urn:rpcop"/></wsdl:input></wsdl:operation></wsdl:binding>
  <wsdl:service name="S"><wsdl:port name="P12" binding="tns:B12"><soap12:address location="http://example.test/s12"/></wsdl:port>`)
          .replace('xmlns:soap=', 'xmlns:soap12="http://schemas.xmlsoap.org/wsdl/soap12/" xmlns:soap=')],
        ['a.xsd', A_XSD('b.xsd')], ['b.xsd', B_XSD('c.xsd')], ['c.xsd', C_XSD],
      ]), valid: '    <r:Submit xmlns:r="urn:rpcop">\n      <st>NEW</st>\n    </r:Submit>', bad: [{ payload: '    <r:Submit xmlns:r="urn:rpcop">\n      <st>X</st>\n    </r:Submit>', msg: /not an element of the set/, line: 5 }] },
      // WSDL-DOCTYPE-PART: a document/literal part given by type= (not WS-I, but common) had no global element, so every
      // body was "No matching global declaration". The body is <partName> in no namespace; validate it as that.
      { name: 'document/literal part given by type= (b:OrderType from b.xsd -> c.xsd)', files: at(B, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('a.xsd'), parts: '<wsdl:part name="order" type="b:OrderType"/>' })],
        ['a.xsd', A_XSD('b.xsd')], ['b.xsd', B_XSD('c.xsd')], ['c.xsd', C_XSD],
      ]), valid: '    <order xmlns:b="urn:b">\n      <b:id>1</b:id>\n      <b:status>NEW</b:status>\n    </order>',
      bad: [{ payload: '    <order xmlns:b="urn:b">\n      <b:id>1</b:id>\n      <b:status>BAD</b:status>\n    </order>', msg: /not an element of the set/, line: 6 }], body: /<order xmlns:(ns\d)="urn:b">\s*<\1:id/ },
      // WSDL-ENCODING: the files arrive decoded (JS strings) but kept their encoding="UTF-16" / "ISO-8859-1" declaration;
      // xmllint reads the UTF-8 bytes it is given with that encoding: UTF-16 did not parse, Latin-1 garbled non-ASCII enums.
      { name: 'encoding="UTF-16" and encoding="ISO-8859-1" declarations on decoded files (non-ASCII enum value)', files: at(B, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('a.xsd') }).replace('encoding="UTF-8"', 'encoding="UTF-16"')],
        ['a.xsd', A_XSD('b.xsd').replace('<?xml version="1.0"?>', '<?xml version="1.0" encoding="UTF-16"?>')],
        ['b.xsd', B_XSD('c.xsd').replace('<?xml version="1.0"?>', "<?xml version='1.0' encoding='ISO-8859-1' standalone='yes'?>")],
        ['c.xsd', C_XSD.replace('<?xml version="1.0"?>', '<?xml version="1.0" encoding="iso-8859-1"?>').replace('value="DONE"', 'value="GRÜN"')],
      ]), valid: ORDER('1', 'GRÜN'), bad: [ENUM] },
      // WSDL-B1: rpc/literal whose part type lives in the soap:body namespace: the synthesized wrapper schema (same
      // targetNamespace) xs:import-ed its own namespace, which libxml refuses, so the set never compiled.
      { name: 'B1 rpc/literal part type in the soap:body namespace (urn:main)', files: at(B, [
        ['main.wsdl', dwsdl({ style: 'rpc', bodyNs: 'urn:main', types: '<xs:schema targetNamespace="urn:main"><xs:simpleType name="Code"><xs:restriction base="xs:string"><xs:enumeration value="A"/></xs:restriction></xs:simpleType></xs:schema>', parts: '<wsdl:part name="code" type="tns:Code"/>' })],
      ]), valid: '    <m:Submit xmlns:m="urn:main">\n      <code>A</code>\n    </m:Submit>', bad: [{ payload: '    <m:Submit xmlns:m="urn:main">\n      <code>B</code>\n    </m:Submit>', msg: /not an element of the set/, line: 5 }] },
    ];
    for (const v of variations) test(v.name, async () => { await check(v); });

    test('a missing file deep in the chain is named in missingImports', async () => {
      const u = await newUser('wsdl_deep_missing');
      const res = await importBundle(u, { main: 'f0', files: at(null, [['main.wsdl', dwsdl({ types: IMPORT_A('a.xsd') })], ['a.xsd', A_XSD('b.xsd')], ['b.xsd', B_XSD('deeper/c.xsd')]]) });
      expect(res.status()).toBe(400);
      const j = await res.json();
      expect(j.missingImports).toEqual(['deeper/c.xsd']);
      expect(j.message).toContain('deeper/c.xsd was not included');
      await u.ctx.dispose();
    });

    // ── the Import dialog itself: the browser fetches (URL) or the user adds (upload / paste) every level ──
    const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    const utf16 = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text.replace(/encoding="UTF-8"/, 'encoding="UTF-16"'), 'utf16le')]);
    /** Serves `site` (absolute URL -> body) and records every GET; a missing entry is a 404, `'hang'` never answers. */
    async function serve(page: Page, site: Record<string, string | Buffer | 'hang'>) {
      const hits: string[] = [];
      await page.route(/https:\/\/(deep|other)\.example\.test\//, async (route) => {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
        const url = route.request().url();
        hits.push(url);
        const body = site[url];
        if (body === 'hang') return; // never fulfilled
        if (body === undefined) return route.fulfill({ status: 404, headers: CORS, body: 'not found' });
        return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/xml' }, body });
      });
      return hits;
    }
    async function openWsdl(page: Page, prefix: string) {
      await registerUser(page, prefix);
      await page.getByTestId('import-btn').click();
      await page.getByTestId('import-tab-wsdl').click();
    }
    /** WSDL-N13: imports on hosts other than the WSDL's own are fetched only after the user allows those hosts. */
    async function allowOtherHosts(page: Page) {
      await expect(page.getByTestId('import-wsdl-remote')).toBeVisible();
      await page.getByTestId('import-wsdl-allow-remote').check();
      await page.getByTestId('import-submit').click();
    }
    const DEEP_SITE = {
      'https://deep.example.test/svc/main.wsdl?wsdl': '﻿' + dwsdl({ types: IMPORT_A('xsd/a.xsd?v=1') }),
      'https://deep.example.test/svc/xsd/a.xsd?v=1': A_XSD('../common/b.xsd'),
      'https://deep.example.test/svc/common/b.xsd': B_XSD('./c.xsd', 'https://other.example.test/d.xsd'),
      'https://deep.example.test/svc/common/c.xsd': C_XSD,
      'https://other.example.test/d.xsd': D_XSD,
    };

    test('URL import fetches every level in the browser (?query, ./, ../, BOM, another host after the user allows it) and the set validates', async ({ page }) => {
      const hits = await serve(page, DEEP_SITE);
      await openWsdl(page, 'wsdl_deep_url');
      await page.getByTestId('import-wsdl-input').fill('https://deep.example.test/svc/main.wsdl?wsdl');
      await page.getByTestId('import-submit').click();
      await expect(page.getByTestId('import-wsdl-blocked')).toContainText('other hosts');
      await expect(page.getByTestId('import-error'), 'R5: the reason is shown once, next to the button').toHaveCount(0);
      await expect(page.getByTestId('import-wsdl-remote')).toContainText('https://other.example.test/d.xsd');
      expect(hits).not.toContain('https://other.example.test/d.xsd');
      await allowOtherHosts(page);
      await expectToast(page, 'success', 'Imported “Deep”: 1 request');
      expect(Array.from(new Set(hits.filter((h) => !h.includes('main.wsdl')))).sort()).toEqual(Object.keys(DEEP_SITE).filter((k) => !k.includes('main.wsdl')).sort());
    });

    test('URL import: an XSD two levels down that answers 404 names that file', async ({ page }) => {
      await serve(page, { ...DEEP_SITE, 'https://deep.example.test/svc/common/c.xsd': undefined as unknown as string });
      await openWsdl(page, 'wsdl_deep_404');
      await page.getByTestId('import-wsdl-input').fill('https://deep.example.test/svc/main.wsdl?wsdl');
      await page.getByTestId('import-submit').click();
      await expect(page.getByTestId('import-error')).toContainText('https://deep.example.test/svc/common/c.xsd');
      await expect(page.getByTestId('import-error')).toContainText('404');
    });

    // WSDL-M5: an unreachable import stopped the whole URL import, even xml.xsd / soap encoding, which the server has.
    test('URL import: well-known schema URLs are never fetched; a 404 import can be added as a file and the import goes on', async ({ page }) => {
      const site = { ...DEEP_SITE, 'https://deep.example.test/svc/common/c.xsd': undefined as unknown as string,
        'https://deep.example.test/svc/xsd/a.xsd?v=1': A_XSD('../common/b.xsd').replace('<xs:import', '<xs:import namespace="http://www.w3.org/XML/1998/namespace" schemaLocation="http://www.w3.org/2001/xml.xsd"/><xs:import') };
      const hits = await serve(page, site);
      const w3: string[] = [];
      await page.route(/https?:\/\/www\.w3\.org\//, (route) => { w3.push(route.request().url()); return route.abort('connectionrefused'); });
      await openWsdl(page, 'wsdl_deep_m5');
      await page.getByTestId('import-wsdl-input').fill('https://deep.example.test/svc/main.wsdl?wsdl');
      await page.getByTestId('import-submit').click();
      await expect(page.getByTestId('import-error')).toContainText('https://deep.example.test/svc/common/c.xsd (HTTP 404)');
      const item = page.getByTestId('import-wsdl-missing-item');
      await expect(item).toHaveCount(1);
      await expect(item).toContainText('Missing');
      await page.getByTestId('import-wsdl-add-files').setInputFiles([{ name: 'c.xsd', mimeType: 'text/xml', buffer: Buffer.from(C_XSD) }]);
      await expect(item).toContainText('Added');
      await allowOtherHosts(page);
      await expectToast(page, 'success', 'Imported “Deep”');
      // the other imports were still fetched
      expect(hits).toContain('https://other.example.test/d.xsd');
      expect(w3).toEqual([]);
    });

    // WSDL-FETCH-ERR: a deep XSD that cannot be fetched (CORS, DNS, refused) failed the import with a bare
    // "Failed to fetch" that did not say which of the files it was; one that never answered spun forever.
    test('URL import: a deep XSD that cannot be fetched, or never answers, is named in the error', async ({ page }) => {
      test.setTimeout(90_000);
      await serve(page, { ...DEEP_SITE, 'https://other.example.test/d.xsd': 'hang' });
      await page.route('https://deep.example.test/svc/common/c.xsd', (route) => route.abort('connectionrefused'));
      await openWsdl(page, 'wsdl_deep_neterr');
      await page.getByTestId('import-wsdl-input').fill('https://deep.example.test/svc/main.wsdl?wsdl');
      await page.getByTestId('import-submit').click();
      // d.xsd is on another host: not requested (so not waited for) until the user allows it
      await expect(page.getByTestId('import-error')).toContainText('https://deep.example.test/svc/common/c.xsd', { timeout: 45_000 });

      await page.unroute('https://deep.example.test/svc/common/c.xsd');
      await allowOtherHosts(page);
      await expect(page.getByTestId('import-error')).toContainText(/https:\/\/other\.example\.test\/d\.xsd.*timed out/, { timeout: 45_000 });
      await expect(page.getByTestId('import-submit')).toBeEnabled();
    });

    test('upload: the missing list grows level by level as files are added, then the import works', async ({ page }) => {
      await openWsdl(page, 'wsdl_deep_partial');
      await page.getByTestId('import-wsdl-file').setInputFiles({ name: 'main.wsdl', mimeType: 'text/xml', buffer: Buffer.from(dwsdl({ types: IMPORT_A('xsd/a.xsd') })) });
      const items = page.getByTestId('import-wsdl-missing-item');
      await expect(items).toHaveCount(1);
      await page.getByTestId('import-wsdl-add-files').setInputFiles([{ name: 'a.xsd', mimeType: 'text/xml', buffer: Buffer.from(A_XSD('../common/b.xsd')) }]);
      await expect(items).toHaveCount(2);
      await expect(items.nth(0)).toContainText('Added');
      await expect(items.nth(1)).toContainText('../common/b.xsd');
      await expect(items.nth(1)).toContainText('Missing');
      await page.getByTestId('import-wsdl-add-files').setInputFiles([
        { name: 'b.xsd', mimeType: 'text/xml', buffer: Buffer.from(B_XSD('./c.xsd', 'sub/d.xsd')) },
        { name: 'c.xsd', mimeType: 'text/xml', buffer: Buffer.from(C_XSD) },
      ]);
      await expect(items).toHaveCount(4);
      await expect(items.nth(3)).toContainText('sub/d.xsd');
      await expect(items.filter({ hasText: 'Missing' })).toHaveCount(1);
      // importing with a level still missing names it
      await page.getByTestId('import-submit').click();
      await expect(page.getByTestId('import-error')).toContainText('sub/d.xsd');
      await page.getByTestId('import-wsdl-add-files').setInputFiles([{ name: 'd.xsd', mimeType: 'text/xml', buffer: Buffer.from(D_XSD) }]);
      await expect(items.filter({ hasText: 'Missing' })).toHaveCount(0);
      await page.getByTestId('import-submit').click();
      await expectToast(page, 'success', 'Imported “Deep”');
    });

    // WSDL-m9: a pasted / uploaded WSDL made the app GET any absolute import (internal hosts too) without asking.
    test('paste: absolute imports are listed and fetched only after the user allows it', async ({ page }) => {
      const hits = await serve(page, DEEP_SITE);
      await openWsdl(page, 'wsdl_deep_remote');
      await page.getByTestId('import-wsdl-text').fill(dwsdl({ types: IMPORT_A('https://deep.example.test/svc/xsd/a.xsd?v=1') }));
      await expect(page.getByTestId('import-wsdl-remote')).toContainText('https://deep.example.test/svc/xsd/a.xsd?v=1');
      // R5-WSDL-IMPORT-BUTTON: Import is disabled while an import on another host waits for the OK, and says why
      await expect(page.getByTestId('import-submit')).toBeDisabled();
      await expect(page.getByTestId('import-submit')).toHaveAttribute('title', /other hosts/);
      await expect(page.getByTestId('import-wsdl-blocked')).toContainText('other hosts');
      expect(hits).toEqual([]);
      await page.getByTestId('import-wsdl-allow-remote').check();
      await page.getByTestId('import-submit').click();
      // WSDL-N13: a.xsd -> b.xsd reach another host the user had not seen: listed, not fetched, asked again
      await expect(page.getByTestId('import-wsdl-blocked')).toContainText('other hosts');
      await expect(page.getByTestId('import-wsdl-remote')).toContainText('https://other.example.test/d.xsd');
      await expect(page.getByTestId('import-wsdl-allow-remote')).not.toBeChecked();
      expect(hits).toContain('https://deep.example.test/svc/xsd/a.xsd?v=1');
      expect(hits).not.toContain('https://other.example.test/d.xsd');
      await allowOtherHosts(page);
      await expectToast(page, 'success', 'Imported “Deep”');
      expect(hits).toContain('https://other.example.test/d.xsd');
    });

    test('paste: a pasted WSDL with a relative chain asks for the files and imports once they are added', async ({ page }) => {
      await openWsdl(page, 'wsdl_deep_paste');
      await page.getByTestId('import-wsdl-text').fill(dwsdl({ types: IMPORT_A('a.xsd') }));
      await expect(page.getByTestId('import-wsdl-missing-item')).toHaveCount(1);
      await page.getByTestId('import-wsdl-add-files').setInputFiles([
        { name: 'a.xsd', mimeType: 'text/xml', buffer: Buffer.from(A_XSD('b.xsd')) },
        { name: 'b.xsd', mimeType: 'text/xml', buffer: Buffer.from(B_XSD('c.xsd')) },
        { name: 'c.xsd', mimeType: 'text/xml', buffer: Buffer.from(C_XSD) },
      ]);
      await expect(page.getByTestId('import-wsdl-missing-item').filter({ hasText: 'Added' })).toHaveCount(3);
      await page.getByTestId('import-submit').click();
      await expectToast(page, 'success', 'Imported “Deep”');
    });

    // EXPLORE-R2-WSDL: an uploaded WSDL whose import on another host could not be fetched said "Add that file below"
    // with nothing below; and a URL typed next to a chosen file was silently ignored.
    test('an uploaded WSDL whose import on another host fails lists it with Add files; adding it imports', async ({ page }) => {
      await serve(page, {});
      await openWsdl(page, 'wsdl_remote_fail');
      await page.getByTestId('import-wsdl-file').setInputFiles({ name: 'main.wsdl', mimeType: 'text/xml', buffer: Buffer.from(dwsdl({ types: IMPORT_A('https://deep.example.test/x/c.xsd') })) });
      await allowOtherHosts(page);
      // R5-WSDL-IMPORT-ERRORS: the file is listed once (with the other-host imports), with the reason, not in a second box
      const remoteItems = page.getByTestId('import-wsdl-remote-item');
      await expect(remoteItems).toHaveCount(1);
      await expect(remoteItems).toContainText('https://deep.example.test/x/c.xsd');
      // serve() answers 404 for a file it does not have: the row says so (an unreachable host says "could not reach").
      await expect(page.getByTestId('import-wsdl-remote-reason')).toContainText('HTTP 404');
      await expect(page.getByTestId('import-wsdl-failed')).toHaveCount(0);
      await expect(page.getByTestId('import-wsdl-pick-file')).toHaveCount(1);
      await expect(page.getByTestId('import-error')).not.toContainText('Failed to fetch');
      await page.getByTestId('import-wsdl-add-files').setInputFiles([{ name: 'c.xsd', mimeType: 'text/xml', buffer: Buffer.from(C_XSD) }]);
      await expect(remoteItems.filter({ hasText: 'Added' })).toHaveCount(1);
    });

    // EXPLORE-R3-WSDL-2: a WSDL whose import is on another host (a WCF ?wsdl=wsdl0), "Fetch them from this machine"
    // unchecked: Import did nothing visible. The reason is shown next to the button, before and after the click.
    const WCF_IMPORT = '<wsdl:import namespace="urn:a" location="http://wcf.test/Service.svc?wsdl=wsdl0"/>';
    test('an import on another host not allowed yet: the reason is shown next to Import', async ({ page }) => {
      const hits = await serve(page, {});
      await openWsdl(page, 'wsdl_blocked_reason');
      await page.getByTestId('import-wsdl-file').setInputFiles({ name: 'main.wsdl', mimeType: 'text/xml', buffer: Buffer.from(dwsdl({ imports: WCF_IMPORT })) });
      const reason = page.getByTestId('import-wsdl-blocked');
      await expect(reason).toContainText('Fetch them from this machine');
      await expect(page.getByTestId('import-submit')).toBeDisabled(); // R5-WSDL-IMPORT-BUTTON
      await expect(page.getByTestId('import-submit')).toHaveAttribute('title', /Fetch them from this machine/);
      await expect(reason).toBeInViewport();
      expect(hits).toEqual([]);
      await page.getByTestId('import-wsdl-allow-remote').check();
      await expect(reason).toHaveCount(0);
    });

    // EXPLORE-R3-WSDL-3: "Add files" appeared only after a failed fetch; the import on another host did not say which
    // file name it is matched by; the added file was then also "not referenced ... will be ignored"; and the two
    // "Add files" inputs shared one DOM id.
    test('an import on another host can be added as a file from the first message, by the file name shown, and imports', async ({ page }) => {
      const hits = await serve(page, {});
      await openWsdl(page, 'wsdl_remote_add');
      await page.getByTestId('import-wsdl-file').setInputFiles({ name: 'main.wsdl', mimeType: 'text/xml', buffer: Buffer.from(dwsdl({ imports: WCF_IMPORT, types: IMPORT_A('a.xsd') })) });
      const remote = page.getByTestId('import-wsdl-remote');
      const item = remote.getByTestId('import-wsdl-remote-item');
      await expect(item).toContainText('http://wcf.test/Service.svc?wsdl=wsdl0');
      await expect(item).toContainText('file name: *wsdl0.wsdl'); // R4-WCF-IMPORT: told apart by the query, as a browser saves it
      await expect(item).toContainText('Missing');
      await expect(remote.getByTestId('import-wsdl-add-files-btn')).toBeVisible();
      await expect(page.getByTestId('import-wsdl-missing')).toBeVisible();
      await expect(page.locator('[id="import-wsdl-add-files"]')).toHaveCount(1);
      await page.getByTestId('import-wsdl-add-files').setInputFiles([
        { name: 'Service.svc.wsdl0.wsdl', mimeType: 'text/xml', buffer: Buffer.from('<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" targetNamespace="urn:a"/>') },
        { name: 'a.xsd', mimeType: 'text/xml', buffer: Buffer.from(A_XSD('b.xsd')) },
        { name: 'b.xsd', mimeType: 'text/xml', buffer: Buffer.from(B_XSD('c.xsd')) },
        { name: 'c.xsd', mimeType: 'text/xml', buffer: Buffer.from(C_XSD) },
      ]);
      await expect(item).toContainText('Added');
      await expect(page.getByTestId('import-wsdl-extra')).toHaveCount(0);
      await expect(page.getByTestId('import-wsdl-blocked')).toHaveCount(0);
      await page.getByTestId('import-submit').click();
      await expectToast(page, 'success', 'Imported “Deep”');
      expect(hits).toEqual([]);
    });

    // WCF-PICK-FILE: an import no added file matches offers "Choose file…" on its row; the chosen file (any name) is its file.
    test('a missing import takes a file chosen by hand on its row, whatever the file is called, and imports', async ({ page }) => {
      const hits = await serve(page, {});
      await openWsdl(page, 'wsdl_pick_file');
      await page.getByTestId('import-wsdl-file').setInputFiles({ name: 'main.wsdl', mimeType: 'text/xml', buffer: Buffer.from(dwsdl({ imports: WCF_IMPORT, types: IMPORT_A('a.xsd') })) });
      const item = page.getByTestId('import-wsdl-remote').getByTestId('import-wsdl-remote-item');
      await expect(item).toContainText('Missing');
      await item.getByTestId('import-wsdl-pick-file').click();
      await page.getByTestId('import-wsdl-pick-file-input').setInputFiles({ name: 'downloaded (1).xml', mimeType: 'text/xml', buffer: Buffer.from('<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" targetNamespace="urn:a"/>') });
      await expect(item).toContainText('Added');
      await expect(item.getByTestId('import-wsdl-pick-file')).toHaveCount(0);
      // R5-WSDL-XSD-SLOT: a WSDL picked for an xsd slot is refused with a clear message
      const xsdRow = page.getByTestId('import-wsdl-missing').getByTestId('import-wsdl-missing-item').filter({ hasText: 'a.xsd' });
      await xsdRow.getByTestId('import-wsdl-pick-file').click();
      await page.getByTestId('import-wsdl-pick-file-input').setInputFiles({ name: 'wrong.xml', mimeType: 'text/xml', buffer: Buffer.from('<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" targetNamespace="urn:a"/>') });
      await expect(page.getByTestId('import-error')).toContainText('is a WSDL, not a schema');
      await expect(xsdRow).toContainText('Missing');
      const rel = page.getByTestId('import-wsdl-missing').getByTestId('import-wsdl-missing-item');
      for (const [name, body] of [['a.xsd', A_XSD('b.xsd')], ['b.xsd', B_XSD('c.xsd')], ['c.xsd', C_XSD]]) {
        const row = rel.filter({ hasText: name });
        await row.getByTestId('import-wsdl-pick-file').click();
        await page.getByTestId('import-wsdl-pick-file-input').setInputFiles({ name: `copy of ${name}.txt`, mimeType: 'text/xml', buffer: Buffer.from(body) });
        await expect(row).toContainText('Added');
      }
      await expect(page.getByTestId('import-wsdl-extra')).toHaveCount(0);
      await page.getByTestId('import-submit').click();
      await expectToast(page, 'success', 'Imported “Deep”');
      expect(hits).toEqual([]);
    });

    // EXPLORE-R3-WSDL-6: pasted text was called "service.wsdl"; a URL answering JSON was "anything is not well-formed
    // XML"; the parser's 0-based "Line: 0" was shown as is.
    test('import errors name the source as the user gave it: the pasted text, a URL that returned JSON, 1-based lines', async ({ page }) => {
      await serve(page, { 'https://deep.example.test/anything': '{"args":{},"url":"https://deep.example.test/anything"}' });
      await openWsdl(page, 'wsdl_error_names');
      const error = page.getByTestId('import-error');
      await page.getByTestId('import-wsdl-text').fill('<foo/>');
      await page.getByTestId('import-submit').click();
      await expect(error).toContainText('The pasted text is not a WSDL document (root element <foo>)');
      await expect(error).not.toContainText('service.wsdl');
      await page.getByTestId('import-wsdl-text').fill('<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" name="X">\n<wsdl:types>\n</wsdl:definitions>');
      await page.getByTestId('import-submit').click();
      await expect(error).toContainText('Unexpected close tag');
      await expect(error).toContainText('Line: 3');
      await page.getByTestId('import-wsdl-input').fill('https://deep.example.test/anything');
      await page.getByTestId('import-submit').click();
      await expect(error).toContainText('https://deep.example.test/anything returned JSON, not XML');
      await expect(error).not.toContainText('not well-formed');
    });

    // EXPLORE-R3-WSDL-1: a file chosen before a URL stayed shown; pasted text and a chosen file were both kept. Each of
    // the three sources (URL, file, pasted text) clears the other two, in state and on screen.
    test('the WSDL comes from one place: URL, file and pasted text each clear the other two', async ({ page }) => {
      await openWsdl(page, 'wsdl_one_source');
      const url = page.getByTestId('import-wsdl-input'), text = page.getByTestId('import-wsdl-text'), fileName = page.getByTestId('import-wsdl-file-name');
      const pick = () => page.getByTestId('import-wsdl-file').setInputFiles({ name: 'main.wsdl', mimeType: 'text/xml', buffer: Buffer.from(dwsdl()) });
      // file -> URL
      await pick();
      await expect(fileName).toHaveText('main.wsdl');
      await expect(text).toHaveValue('');
      await url.fill('https://deep.example.test/svc/main.wsdl?wsdl');
      await expect(fileName).toHaveText('No file chosen');
      await expect(text).toHaveValue('');
      // URL -> file
      await pick();
      await expect(url).toHaveValue('');
      await expect(fileName).toHaveText('main.wsdl');
      // file -> pasted text
      await text.fill(dwsdl());
      await expect(fileName).toHaveText('No file chosen');
      await expect(url).toHaveValue('');
      // pasted text -> file
      await pick();
      await expect(text).toHaveValue('');
      await expect(fileName).toHaveText('main.wsdl');
      // pasted text -> URL, URL -> pasted text
      await text.fill(dwsdl());
      await url.fill('https://deep.example.test/svc/main.wsdl?wsdl');
      await expect(text).toHaveValue('');
      await expect(fileName).toHaveText('No file chosen');
      await text.fill(dwsdl());
      await expect(url).toHaveValue('');
      // the import uses the one source shown: the pasted text (nothing is fetched)
      const hits = await serve(page, {});
      await page.getByTestId('import-submit').click();
      await expect(page.getByTestId('import-wsdl-result')).toContainText('Imported “Deep”');
      expect(hits).toEqual([]);
    });

    // WSDL-UTF16: files saved as UTF-16 (BOM FF FE) were decoded as UTF-8, so they were not XML at all.
    test('UTF-16 files import: by URL (deep XSD) and by upload (WSDL and an added XSD)', async ({ page }) => {
      await serve(page, { ...DEEP_SITE, 'https://deep.example.test/svc/common/c.xsd': utf16(C_XSD) as unknown as string });
      await openWsdl(page, 'wsdl_deep_utf16');
      await page.getByTestId('import-wsdl-input').fill('https://deep.example.test/svc/main.wsdl?wsdl');
      await page.getByTestId('import-submit').click();
      await allowOtherHosts(page);
      await expectToast(page, 'success', 'Imported “Deep”');

      await page.getByTestId('import-btn').click();
      await page.getByTestId('import-tab-wsdl').click();
      await page.getByTestId('import-wsdl-file').setInputFiles({ name: 'main.wsdl', mimeType: 'text/xml', buffer: utf16(dwsdl({ types: IMPORT_A('a.xsd') })) });
      await expect(page.getByTestId('import-wsdl-missing-item')).toContainText('a.xsd');
      await page.getByTestId('import-wsdl-add-files').setInputFiles([
        { name: 'a.xsd', mimeType: 'text/xml', buffer: utf16(A_XSD('b.xsd')) },
        { name: 'b.xsd', mimeType: 'text/xml', buffer: Buffer.from(B_XSD('c.xsd')) },
        { name: 'c.xsd', mimeType: 'text/xml', buffer: Buffer.from(C_XSD) },
      ]);
      await expect(page.getByTestId('import-wsdl-missing-item').filter({ hasText: 'Added' })).toHaveCount(3);
      await page.getByTestId('import-submit').click();
      await expectToast(page, 'success', 'Imported “Deep');
    });

    test('the largest bundle the client sends (50 files, 4 MB of attribute-dense XSD) imports and validates', async () => {
      test.setTimeout(120_000);
      const u = await newUser('wsdl_deep_big');
      const n = 48;
      const main = dwsdl({ types: Array.from({ length: n }, (_, i) => `<xs:schema targetNamespace="urn:w${i}"><xs:import namespace="urn:n${i}" schemaLocation="n${i}.xsd"/></xs:schema>`).join('') + IMPORT_A('a.xsd') });
      // n0.xsd .. n47.xsd: thousands of declarations each; a.xsd (the 50th file) holds the operation's element
      const aXsd = xsd('urn:a', '<xs:import namespace="urn:n1" schemaLocation="n1.xsd"/><xs:element name="Order"><xs:complexType><xs:sequence><xs:element ref="n1:e7" xmlns:n1="urn:n1"/></xs:sequence></xs:complexType></xs:element>');
      const per = Math.floor((4 * 1024 * 1024 - main.length - aXsd.length) / n);
      const files = [{ id: 'f0', name: 'main.wsdl', content: main }];
      for (let i = 0; i < n; i++) {
        const head = `<?xml version="1.0"?>\n<xs:schema xmlns:xs="${XSN}" targetNamespace="urn:n${i}" elementFormDefault="qualified">\n`;
        const tail = '</xs:schema>';
        let body = '';
        for (let k = 0; head.length + body.length + tail.length < per - 60; k++) body += `<xs:element name="e${k}" type="xs:string" nillable="true"/>\n`;
        const content = head + body + `<!--${'x'.repeat(per - head.length - body.length - tail.length - 7)}-->` + tail;
        files.push({ id: `f${i + 1}`, name: `n${i}.xsd`, content });
      }
      files.push({ id: `f${n + 1}`, name: 'a.xsd', content: aXsd });
      const total = files.reduce((s, f) => s + f.content.length, 0);
      expect(files).toHaveLength(50);
      expect(total).toBeLessThanOrEqual(4 * 1024 * 1024);
      expect(total).toBeGreaterThan(4 * 1024 * 1024 - 200);
      const t0 = Date.now();
      const res = await importBundle(u, { main: 'f0', files });
      expect(res.status(), (await res.text()).slice(0, 300)).toBe(200);
      expect(Date.now() - t0, 'import time').toBeLessThan(30_000);
      const { collectionId } = await res.json();
      const [schema] = await (await u.ctx.get(`/api/collections/${collectionId}/schemas`)).json();
      const set = await (await u.ctx.get(`/api/schemas/${schema.id}/validation`)).json();
      const run = (payload: string) => validateXML({ xml: [{ fileName: 'payload.xml', contents: payload }], schema: [{ fileName: set.root, contents: set.files[set.root] }], preload: Object.entries(set.files).filter(([k]) => k !== set.root).map(([fileName, contents]) => ({ fileName, contents })), initialMemoryPages: 256, maxMemoryPages: 1024 });
      expect((await run('<a:Order xmlns:a="urn:a" xmlns:n="urn:n1"><n:e7>x</n:e7></a:Order>')).valid).toBe(true);
      expect((await run('<a:Order xmlns:a="urn:a" xmlns:n="urn:n1"><n:e8>x</n:e8></a:Order>')).valid).toBe(false);
      await u.ctx.dispose();
    });

    // WSDL-COLLIDE: uploaded files are matched by file name only, so v1/types.xsd and v2/types.xsd both resolved to the
    // one types.xsd the user added; the soap library crashed with "Cannot read properties of undefined".
    test('upload: two different imports matched to one same-named file give a clear 400', async () => {
      const u = await newUser('wsdl_deep_collide');
      const res = await importBundle(u, { main: 'f0', files: at(null, [
        ['main.wsdl', dwsdl({ types: IMPORT_A('a.xsd') })], ['a.xsd', A_XSD('v1/types.xsd')], ['v2/types.xsd', B_XSD('../v2/types.xsd').replace('../v2/types.xsd', 'types.xsd')],
      ]) });
      expect(res.status()).toBe(400);
      const { message } = await res.json();
      expect(message).toContain('types.xsd');
      expect(message).toMatch(/expects urn:c/);
      expect(message).toMatch(/URL/);
      await u.ctx.dispose();
    });

    test('a DOCTYPE whose entity is used, in a file three imports deep, is refused', async () => {
      const u = await newUser('wsdl_deep_dtd');
      const res = await importBundle(u, { main: 'f0', files: at(B, [['main.wsdl', dwsdl({ types: IMPORT_A('a.xsd') })], ['a.xsd', A_XSD('b.xsd')], ['b.xsd', B_XSD('c.xsd')], ['c.xsd', C_XSD.replace('<?xml version="1.0"?>', '<?xml version="1.0"?><!DOCTYPE x SYSTEM "http://127.0.0.1:1/x.dtd">').replace('value="DONE"', 'value="&done;"')]]) });
      expect(res.status()).toBe(400);
      expect((await res.json()).message).toContain('DTDs are not allowed in WSDL/XSD');
      await u.ctx.dispose();
    });

    // ── WSDL-REVIEW: findings of the WSDL standards review of 1.10.19 ──
    test.describe('WSDL-REVIEW', () => {
      /** Imports `files` (single WSDL text allowed); returns the requests and the stored validation set. */
      async function imported(files: string | { id: string; name: string; url?: string; content: string }[]) {
        const u = await newUser('wsdl_review');
        const list = typeof files === 'string' ? [{ id: 'f0', name: 'r.wsdl', content: files }] : files;
        const res = await importBundle(u, { main: 'f0', files: list });
        const json = await res.json();
        expect(res.status(), JSON.stringify(json)).toBe(200);
        const reqs = await requestsOf(u, json.collectionId);
        const [schema] = await (await u.ctx.get(`/api/collections/${json.collectionId}/schemas`)).json();
        const set = await (await u.ctx.get(`/api/schemas/${schema.id}/validation`)).json();
        await u.ctx.dispose();
        return { reqs, set, warnings: (json.warnings ?? []) as { code: string; message: string }[] };
      }
      /** xmllint over `payload` (no envelope) against the set; a set that does not compile is an error too. */
      async function lint(set: { root: string; files: Record<string, string> }, payload: string) {
        const r = await validateXML({
          xml: [{ fileName: 'payload.xml', contents: payload }],
          schema: [{ fileName: set.root, contents: set.files[set.root] }],
          preload: Object.entries(set.files).filter(([n]) => n !== set.root).map(([fileName, contents]) => ({ fileName, contents })),
        }).catch((e: Error) => ({ valid: false, errors: [{ rawMessage: `schema did not compile: ${e.message}` }] }));
        return (r.errors as { rawMessage: string }[]).map((e) => e.rawMessage);
      }
      /** The payload element of a generated envelope. */
      const payloadOf = (raw: string) => raw.replace(/^[\s\S]*?<soapenv:Body>\s*/, '').replace(/\s*<\/soapenv:Body>[\s\S]*$/, '');
      /** document/literal WSDL whose single part is element t:Req (urn:t) unless `part` says otherwise. */
      const docWsdl = (types: string, part = '<wsdl:part name="p" xmlns:t="urn:t" element="t:Req"/>') => dwsdl({ types, parts: part });

      test('B2 the sample body of 8 levels x 8 children is capped and says so; a recursive element ref terminates', async () => {
        const levels = Array.from({ length: 8 }, (_, i) => `<xs:complexType name="T${i}"><xs:sequence>${Array.from({ length: 8 }, (_, k) => `<xs:element name="e${k}" type="${i < 7 ? `tns:T${i + 1}` : 'xs:string'}"/>`).join('')}</xs:sequence></xs:complexType>`).join('');
        const t0 = Date.now();
        const big = await imported(docWsdl(`<xs:schema targetNamespace="urn:t" xmlns:tns="urn:t" elementFormDefault="qualified"><xs:element name="Req" type="tns:T0"/>${levels}</xs:schema>`));
        expect(Date.now() - t0).toBeLessThan(15000);
        const raw = big.reqs[0].body.raw as string;
        expect(raw.length).toBeLessThan(300 * 1024);
        expect(raw).toContain('<!-- truncated');
        expect(raw).toMatch(/<\/soapenv:Envelope>$/);

        const rec = await imported(docWsdl('<xs:schema targetNamespace="urn:t" xmlns:tns="urn:t" elementFormDefault="qualified"><xs:element name="Req"><xs:complexType><xs:sequence><xs:element name="name" type="xs:string"/><xs:element ref="tns:Req" minOccurs="0" maxOccurs="unbounded"/></xs:sequence></xs:complexType></xs:element></xs:schema>'));
        const body = payloadOf(rec.reqs[0].body.raw);
        expect(body.match(/<ns\d:Req\b/g)).toHaveLength(1);
        expect(await lint(rec.set, body.replace('?<!-- xs:string -->', 'x'))).toEqual([]);
      });

      const AUTH_REQ = '<xs:schema targetNamespace="urn:t" elementFormDefault="qualified"><xs:element name="Auth"><xs:complexType><xs:sequence><xs:element name="token" type="xs:string"/></xs:sequence></xs:complexType></xs:element><xs:element name="Req"><xs:complexType><xs:sequence><xs:element name="a" type="xs:int"/></xs:sequence></xs:complexType></xs:element></xs:schema>';
      test('M1 a part bound by soap:header / soap12:header is not the body element (soap:body without parts=)', async () => {
        for (const [h, extra] of [['soap:header', ''], ['soap12:header', ' xmlns:soap12="http://schemas.xmlsoap.org/wsdl/soap12/"']]) {
          const w = docWsdl(AUTH_REQ, '<wsdl:part name="hdr" xmlns:t="urn:t" element="t:Auth"/><wsdl:part name="body" xmlns:t="urn:t" element="t:Req"/>')
            .replace('<wsdl:input><soap:body', `<wsdl:input><${h}${extra} message="tns:In" part="hdr" use="literal"/><soap:body`);
          const { reqs, set } = await imported(w);
          expect(Object.values(set.operations)[0], h).toMatchObject({ inputElement: { ns: 'urn:t', local: 'Req' } });
          expect(payloadOf(reqs[0].body.raw), h).toMatch(/^<ns\d:Req /);
        }
      });

      test('M2 operations are keyed service/port#operation; rpc wrappers of one QName with different parts get their own root', async () => {
        const F06 = `<?xml version="1.0"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:soap12="http://schemas.xmlsoap.org/wsdl/soap12/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:tns="urn:t" targetNamespace="urn:t">
  <wsdl:types><xs:schema targetNamespace="urn:t"/></wsdl:types>
  <wsdl:message name="InA"><wsdl:part name="a" type="xs:int"/></wsdl:message>
  <wsdl:message name="InB"><wsdl:part name="b" type="xs:date"/></wsdl:message>
  <wsdl:portType name="PTA"><wsdl:operation name="Get"><wsdl:input message="tns:InA"/></wsdl:operation></wsdl:portType>
  <wsdl:portType name="PTB"><wsdl:operation name="Get"><wsdl:input message="tns:InB"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="BA" type="tns:PTA"><soap:binding style="rpc" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="Get"><soap:operation soapAction="a"/><wsdl:input><soap:body use="literal" namespace="urn:t"/></wsdl:input></wsdl:operation></wsdl:binding>
  <wsdl:binding name="BB" type="tns:PTB"><soap12:binding style="rpc" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="Get"><soap12:operation soapAction="b"/><wsdl:input><soap12:body use="literal" namespace="urn:t"/></wsdl:input></wsdl:operation></wsdl:binding>
  <wsdl:service name="SA"><wsdl:port name="Soap" binding="tns:BA"><soap:address location="http://h.test/a"/></wsdl:port></wsdl:service>
  <wsdl:service name="SB"><wsdl:port name="Soap" binding="tns:BB"><soap12:address location="http://h.test/b"/></wsdl:port></wsdl:service>
</wsdl:definitions>`;
        const { reqs, set } = await imported(F06);
        expect(reqs.map((r: any) => r.settings?.schema?.operation).sort()).toEqual(['SA/Soap#Get', 'SB/Soap#Get']);
        const a = set.operations['SA/Soap#Get'], b = set.operations['SB/Soap#Get'];
        expect([a?.soapVersion, b?.soapVersion]).toEqual(['1.1', '1.2']);
        const asA = { root: a.root ?? set.root, files: set.files }, asB = { root: b.root ?? set.root, files: set.files };
        expect(await lint(asA, '<t:Get xmlns:t="urn:t"><a>1</a></t:Get>')).toEqual([]);
        expect(await lint(asB, '<t:Get xmlns:t="urn:t"><b>2026-12-10</b></t:Get>')).toEqual([]);
        expect((await lint(asB, '<t:Get xmlns:t="urn:t"><a>1</a></t:Get>')).join()).toMatch(/not expected/);
      });

      test('M7 bodyParts: 0 for an empty input message, 1 for a document part and for an rpc wrapper', async () => {
        const empty = await imported(docWsdl('<xs:schema targetNamespace="urn:t"/>', ''));
        expect(Object.values(empty.set.operations)[0]).toMatchObject({ bodyParts: 0, inputElement: null });
        const doc = await imported(docWsdl('<xs:schema targetNamespace="urn:t" elementFormDefault="qualified"><xs:element name="Req" type="xs:int"/></xs:schema>'));
        expect(Object.values(doc.set.operations)[0]).toMatchObject({ bodyParts: 1 });
        const rpc = await imported(dwsdl({ style: 'rpc', bodyNs: 'urn:r', parts: '' }));
        expect(Object.values(rpc.set.operations)[0]).toMatchObject({ bodyParts: 1, inputElement: { ns: 'urn:r', local: 'Submit' } });
      });

      test('M8 messages, portTypes and bindings are resolved by QName, not local name (two WSDLs, same local names)', async () => {
        const defs = (tns: string, el: string, svc: string, extra = '') => `<?xml version="1.0"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="${XSN}" xmlns:x="${tns}" xmlns:t="urn:t" targetNamespace="${tns}">
  ${extra}
  <wsdl:message name="In"><wsdl:part name="p" element="t:${el}"/></wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="Op"><wsdl:input message="x:In"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="B" type="x:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="Op"><soap:operation soapAction="${el}"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
  <wsdl:service name="${svc}"><wsdl:port name="P" binding="x:B"><soap:address location="http://h.test/${svc}"/></wsdl:port></wsdl:service>
</wsdl:definitions>`;
        const main = defs('urn:main', 'ReqA', 'SA', `<wsdl:import namespace="urn:other" location="other.wsdl"/><wsdl:types><xs:schema targetNamespace="urn:t" elementFormDefault="qualified"><xs:element name="ReqA" type="xs:int"/><xs:element name="ReqB" type="xs:string"/></xs:schema></wsdl:types>`);
        const { set } = await imported(at(B, [['main.wsdl', main], ['other.wsdl', defs('urn:other', 'ReqB', 'SB')]]));
        expect(set.operations['SA/P#Op']).toMatchObject({ soapAction: 'ReqA', inputElement: { ns: 'urn:t', local: 'ReqA' } });
        expect(set.operations['SB/P#Op']).toMatchObject({ soapAction: 'ReqB', inputElement: { ns: 'urn:t', local: 'ReqB' } });
      });

      test('M9 a SOAP 1.1 request always has a SOAPAction header ("" when the action is empty or missing)', async () => {
        const types = '<xs:schema targetNamespace="urn:t" elementFormDefault="qualified"><xs:element name="Req" type="xs:int"/></xs:schema>';
        for (const w of [docWsdl(types).replace('soapAction="urn:submit"', 'soapAction=""'), docWsdl(types).replace('<soap:operation soapAction="urn:submit"/>', '')]) {
          const { reqs } = await imported(w);
          expect(reqs[0].headers.find((h: any) => h.key === 'SOAPAction')).toMatchObject({ value: '""', enabled: true });
        }
      });

      test('m3 namespace URIs with & and quotes are escaped in the sample body and the synthesized rpc schema', async () => {
        const NSX = 'urn:x?a=1&amp;b="2"'.replace(/"/g, '&quot;');
        const w = dwsdl({ style: 'rpc', bodyNs: NSX, types: `<xs:schema targetNamespace="${NSX}"><xs:simpleType name="Code"><xs:restriction base="xs:string"><xs:enumeration value="A"/></xs:restriction></xs:simpleType></xs:schema>`, parts: `<wsdl:part name="code" xmlns:k="${NSX}" type="k:Code"/>` });
        const { reqs, set } = await imported(w);
        const body = payloadOf(reqs[0].body.raw);
        expect(body).toContain(`="${NSX}"`);
        expect(await lint(set, body)).toEqual([]);
        expect((await lint(set, body.replace(/>A</, '>B<'))).join()).toMatch(/not an element of the set/);
      });

      test('m4 SwA: soap:body inside mime:multipartRelated/mime:part is found (namespace, parts=)', async () => {
        const w = dwsdl({ style: 'rpc', parts: '<wsdl:part name="id" type="xs:int"/><wsdl:part name="file" type="xs:base64Binary"/>' })
          .replace('<wsdl:input><soap:body use="literal"/></wsdl:input>', '<wsdl:input><mime:multipartRelated xmlns:mime="http://schemas.xmlsoap.org/wsdl/mime/"><mime:part><soap:body parts="id" use="literal" namespace="urn:swa"/></mime:part><mime:part><mime:content part="file" type="application/octet-stream"/></mime:part></mime:multipartRelated></wsdl:input>');
        const { set, reqs } = await imported(w);
        expect(Object.values(set.operations)[0]).toMatchObject({ inputElement: { ns: 'urn:swa', local: 'Submit' } });
        const body = payloadOf(reqs[0].body.raw);
        expect(body).toMatch(/<ns1:Submit xmlns:ns1="urn:swa">\s*<id>/);
        expect(body).not.toContain('<file>');
        expect(await lint(set, body.replace(/\?<!--[^>]*-->/, '1'))).toEqual([]);
      });

      test('m8 upload: Windows-style schemaLocations (..\\xsd\\a.xsd, C:\\xsd\\b.xsd) resolve to the added files by name', async () => {
        const files = at(null, [['main.wsdl', dwsdl({ types: IMPORT_A('..\\xsd\\a.xsd') })], ['a.xsd', A_XSD('C:\\xsd\\b.xsd')], ['b.xsd', B_XSD('c.xsd')], ['c.xsd', C_XSD]]);
        const { set } = await imported(files);
        expect(await lint(set, ORDER('1', 'NEW'))).toEqual([]);
      });

      test('m7 sample body: soap:header stubs, required attributes, first enum value, simpleContent, maxOccurs=0 left out', async () => {
        const types = `<xs:schema targetNamespace="urn:t" elementFormDefault="qualified">
  <xs:element name="Auth"><xs:complexType><xs:sequence><xs:element name="token" type="xs:string"/></xs:sequence></xs:complexType></xs:element>
  <xs:simpleType name="Kind"><xs:restriction base="xs:string"><xs:enumeration value="X"/><xs:enumeration value="Y"/></xs:restriction></xs:simpleType>
  <xs:element name="Req"><xs:complexType><xs:sequence>
    <xs:element name="kind" xmlns:t="urn:t" type="t:Kind"/>
    <xs:element name="mode"><xs:simpleType><xs:restriction base="xs:string"><xs:enumeration value="FAST"/></xs:restriction></xs:simpleType></xs:element>
    <xs:element name="gone" type="xs:string" maxOccurs="0" minOccurs="0"/>
    <xs:element name="money"><xs:complexType><xs:simpleContent><xs:extension base="xs:decimal"><xs:attribute name="currency" type="xs:string" use="required"/></xs:extension></xs:simpleContent></xs:complexType></xs:element>
  </xs:sequence><xs:attribute name="id" type="xs:int" use="required"/><xs:attribute name="opt" type="xs:int"/></xs:complexType></xs:element>
</xs:schema>`;
        const w = docWsdl(types, '<wsdl:part name="hdr" xmlns:t="urn:t" element="t:Auth"/><wsdl:part name="body" xmlns:t="urn:t" element="t:Req"/>')
          .replace('<wsdl:input><soap:body', '<wsdl:input><soap:header message="tns:In" part="hdr" use="literal"/><soap:body');
        const raw = (await imported(w)).reqs[0].body.raw as string;
        expect(raw).toMatch(/<soapenv:Header>\s*<(ns\d):Auth xmlns:\1="urn:t">\s*<\1:token>/);
        const body = payloadOf(raw);
        expect(body).toMatch(/^<(ns\d):Req xmlns:\1="urn:t" id="0"/);
        expect(body).not.toContain(' opt=');
        expect(body).toMatch(/:kind>X</);
        expect(body).toMatch(/:mode>FAST</);
        expect(body).not.toContain(':gone');
        expect(body).toMatch(/<(ns\d):money currency="string">0.00<\/\1:money>/);
      });

      test('UX P2-6 a fresh request body passes Validate as generated: typed fields get type-valid placeholders, not ?', async () => {
        const types = `<xs:schema targetNamespace="urn:t" elementFormDefault="qualified"><xs:element name="Req"><xs:complexType><xs:sequence>
    <xs:element name="date" type="xs:date"/><xs:element name="n" type="xs:int"/><xs:element name="ok" type="xs:boolean"/><xs:element name="amount" type="xs:decimal"/><xs:element name="name" type="xs:string"/>
  </xs:sequence><xs:attribute name="id" type="xs:int" use="required"/></xs:complexType></xs:element></xs:schema>`;
        const { reqs, set } = await imported(docWsdl(types));
        const body = payloadOf(reqs[0].body.raw);
        expect(body).not.toMatch(/>\?</);
        expect(await lint(set, body)).toEqual([]);
      });

      test('m2 a document part given by type= is stored as bare; two body parts give bodyParts 2', async () => {
        const typed = await imported(docWsdl('<xs:schema targetNamespace="urn:t"><xs:simpleType name="Code"><xs:restriction base="xs:string"/></xs:simpleType></xs:schema>', '<wsdl:part name="code" xmlns:t="urn:t" type="t:Code"/>'));
        expect(Object.values(typed.set.operations)[0]).toMatchObject({ bare: true, inputElement: { ns: '', local: 'code' } });
        const two = await imported(docWsdl('<xs:schema targetNamespace="urn:t"><xs:element name="A" type="xs:int"/><xs:element name="B" type="xs:int"/></xs:schema>', '<wsdl:part name="a" xmlns:t="urn:t" element="t:A"/><wsdl:part name="b" xmlns:t="urn:t" element="t:B"/>'));
        expect(Object.values(two.set.operations)[0]).toMatchObject({ bodyParts: 2 });
        expect(Object.values(two.set.operations)[0]).not.toHaveProperty('bare');
      });

      test('m6 warnings: abstract WSDL, missing binding / portType / operation, undeclared part element, output-only operation', async () => {
        const codes = (ws: { code: string; message: string }[]) => ws.map((w) => w.message).join('\n');
        const abstract = dwsdl({ types: '<xs:schema targetNamespace="urn:a"/>' }).replace(/<wsdl:binding[\s\S]*<\/wsdl:service>/, '');
        expect(codes((await imported(abstract)).warnings)).toMatch(/no service/);
        const noBinding = dwsdl({ types: '<xs:schema targetNamespace="urn:a"/>' }).replace('binding="tns:B"', 'binding="tns:Nope"');
        expect(codes((await imported(noBinding)).warnings)).toMatch(/binding tns:Nope, which is not in the WSDL/);
        const noPt = dwsdl({ types: '<xs:schema targetNamespace="urn:a"/>' }).replace('type="tns:PT"', 'type="tns:Gone"');
        expect(codes((await imported(noPt)).warnings)).toMatch(/portType tns:Gone, which is not in the WSDL/);
        const noOp = dwsdl({ types: '<xs:schema targetNamespace="urn:a"/>' }).replace('<wsdl:operation name="Submit"><wsdl:input', '<wsdl:operation name="Other"><wsdl:input');
        expect(codes((await imported(noOp)).warnings)).toMatch(/operation Submit is not in portType/);
        const undeclared = dwsdl({ types: '<xs:schema targetNamespace="urn:a"/>' });
        expect(codes((await imported(undeclared)).warnings)).toMatch(/element a:Order, which no schema declares/);
        // EXPLORE-R3-WSDL-5: names as the WSDL writes them (tns:Nope), never {namespace}local
        expect(codes((await imported(undeclared)).warnings) + codes((await imported(noBinding)).warnings) + codes((await imported(noPt)).warnings)).not.toMatch(/\{urn:/);
        const outOnly = dwsdl({ types: '<xs:schema targetNamespace="urn:a" elementFormDefault="qualified"><xs:element name="Order" type="xs:int"/></xs:schema>' })
          .replace('<wsdl:operation name="Submit"><wsdl:input message="tns:In"/></wsdl:operation>', '<wsdl:operation name="Submit"><wsdl:output message="tns:In"/></wsdl:operation>');
        expect(codes((await imported(outOnly)).warnings)).toMatch(/Submit has no input/);
      });

      test('m5 rpc wrapper: a part type in no namespace, and a schema that already declares the wrapper element', async () => {
        const noNs = await imported(dwsdl({ style: 'rpc', bodyNs: 'urn:r', types: '<xs:schema><xs:simpleType name="Code"><xs:restriction base="xs:string"><xs:enumeration value="A"/></xs:restriction></xs:simpleType></xs:schema>', parts: '<wsdl:part name="code" type="Code"/>' }));
        expect(await lint(noNs.set, '<r:Submit xmlns:r="urn:r"><code>A</code></r:Submit>')).toEqual([]);
        expect((await lint(noNs.set, '<r:Submit xmlns:r="urn:r"><code>B</code></r:Submit>')).join()).toMatch(/not an element of the set/);
        const declared = await imported(dwsdl({ style: 'rpc', bodyNs: 'urn:r', types: '<xs:schema targetNamespace="urn:r"><xs:element name="Submit"><xs:complexType><xs:sequence><xs:element name="n" type="xs:int"/></xs:sequence></xs:complexType></xs:element></xs:schema>', parts: '<wsdl:part name="n" type="xs:int"/>' }));
        expect(await lint(declared.set, '<r:Submit xmlns:r="urn:r"><n>1</n></r:Submit>')).toEqual([]);
      });

      test('M3 XSD 1.1 constructs are named in an import warning', async () => {
        const cases: [string, string][] = [
          ['xs:assert', '<xs:element name="Req"><xs:complexType><xs:sequence><xs:element name="a" type="xs:int"/></xs:sequence><xs:assert test="a gt 0"/></xs:complexType></xs:element>'],
          ['xs:openContent', '<xs:element name="Req"><xs:complexType><xs:openContent><xs:any processContents="lax"/></xs:openContent><xs:sequence><xs:element name="a" type="xs:int"/></xs:sequence></xs:complexType></xs:element>'],
          ['xs:alternative', '<xs:element name="Req" type="xs:anyType"><xs:alternative test="@k" type="xs:string"/></xs:element>'],
          ['xs:dateTimeStamp', '<xs:element name="Req" type="xs:dateTimeStamp"/>'],
          ['xs:all with maxOccurs > 1', '<xs:element name="Req"><xs:complexType><xs:all><xs:element name="a" type="xs:int" maxOccurs="3"/></xs:all></xs:complexType></xs:element>'],
          ['vc:minVersion', '<xs:element name="Req" type="xs:int" xmlns:vc="http://www.w3.org/2007/XMLSchema-versioning" vc:minVersion="1.1"/>'],
        ];
        for (const [construct, decl] of cases) {
          const { warnings } = await imported(docWsdl(`<xs:schema targetNamespace="urn:t" elementFormDefault="qualified">${decl}</xs:schema>`));
          const w = warnings.find((x) => x.code === 'xsd11');
          expect(w?.message, construct).toContain(construct);
          expect(w?.message, construct).toContain('XSD 1.1');
        }
        const plain = await imported(docWsdl('<xs:schema targetNamespace="urn:t" elementFormDefault="qualified"><xs:element name="Req" type="xs:int"/></xs:schema>'));
        expect(plain.warnings.filter((x) => x.code === 'xsd11')).toEqual([]);
      });

      test('M3 well-known schemas imported by namespace only or by their absolute URL come from built-in copies', async () => {
        const WSSE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd';
        const DS = 'http://www.w3.org/2000/09/xmldsig#';
        const ENC = 'http://schemas.xmlsoap.org/soap/encoding/';
        const types = `<xs:schema targetNamespace="urn:t" elementFormDefault="qualified" xmlns:t="urn:t" xmlns:soapenc="${ENC}" xmlns:wsse="${WSSE}" xmlns:ds="${DS}" xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/">
  <xs:import namespace="${ENC}"/>
  <xs:import namespace="http://www.w3.org/XML/1998/namespace"/>
  <xs:import namespace="${WSSE}" schemaLocation="${WSSE}"/>
  <xs:import namespace="${DS}" schemaLocation="http://www.w3.org/TR/2002/REC-xmldsig-core-20020212/xmldsig-core-schema.xsd"/>
  <xs:import namespace="http://www.w3.org/2005/08/addressing" schemaLocation="https://www.w3.org/2006/03/addressing/ws-addr.xsd"/>
  <xs:import namespace="http://www.w3.org/2005/05/xmlmime"/>
  <xs:complexType name="ArrayOfString"><xs:complexContent><xs:restriction base="soapenc:Array"><xs:attribute ref="soapenc:arrayType" wsdl:arrayType="xs:string[]"/></xs:restriction></xs:complexContent></xs:complexType>
  <xs:element name="Req"><xs:complexType><xs:sequence><xs:element name="a" type="xs:int"/><xs:element ref="wsse:Security" minOccurs="0"/><xs:element ref="ds:Signature" minOccurs="0"/><xs:element name="names" type="t:ArrayOfString" minOccurs="0"/></xs:sequence><xs:attribute ref="xml:lang"/></xs:complexType></xs:element>
</xs:schema>`;
        for (const base of [B, null]) {
          const files = at(base, [['main.wsdl', docWsdl(types)]]);
          const { set } = await imported(files);
          expect(await lint(set, `<t:Req xmlns:t="urn:t" xml:lang="en"><t:a>1</t:a><wsse:Security xmlns:wsse="${WSSE}"><wsse:UsernameToken><wsse:Username>u</wsse:Username></wsse:UsernameToken></wsse:Security></t:Req>`), String(base)).toEqual([]);
          expect((await lint(set, `<t:Req xmlns:t="urn:t"><t:a>1</t:a><ds:Signature xmlns:ds="${DS}"><ds:SignatureValue>AA==</ds:SignatureValue></ds:Signature></t:Req>`)).join(), String(base)).toMatch(/SignatureValue': This element is not expected. Expected is \( \{http:\/\/www.w3.org\/2000\/09\/xmldsig#\}SignedInfo/);
        }
      });

      test('M4 a DOCTYPE without entity references is ignored (xmldsig style); entities in use, XXE and billion laughs are refused', async () => {
        const dsigStyle = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE schema
  PUBLIC "-//W3C//DTD XMLSchema 200102//EN" "http://www.w3.org/2001/XMLSchema.dtd"
 [
   <!ATTLIST schema xmlns:ds CDATA #FIXED "urn:ds">
   <!ENTITY dsig 'urn:ds'>
   <!ENTITY % p ''>
   <!ENTITY % s ''>
  ]>
<!-- a comment before the root -->
<xs:schema xmlns:xs="${XSN}" xmlns:ds="urn:ds" targetNamespace="urn:ds" elementFormDefault="qualified">
  <xs:annotation><xs:documentation><![CDATA[ <!DOCTYPE html> is not a DTD here ]]> neither is &lt;!DOCTYPE in text</xs:documentation></xs:annotation>
  <xs:element name="Req"><xs:complexType><xs:sequence><xs:element name="n" type="xs:int"/></xs:sequence></xs:complexType></xs:element>
</xs:schema>`;
        const main = docWsdl(IMPORT_A('ds.xsd').replace('urn:a', 'urn:ds'), '<wsdl:part name="p" xmlns:d="urn:ds" element="d:Req"/>');
        const ok = await imported(at(B, [['main.wsdl', main], ['ds.xsd', dsigStyle]]));
        const lines = await lint(ok.set, '\n\n\n    <d:Req xmlns:d="urn:ds"><d:n>x</d:n></d:Req>');
        expect(lines.join()).toMatch(/^payload\.xml:4: .*'x' is not a valid value/);
        // the stored copy keeps its line count (the DOCTYPE is blanked, not removed)
        const stored = Object.values(ok.set.files as Record<string, string>).find((t) => t.includes('neither is'))!;
        expect(stored.split('\n').length).toBe(dsigStyle.split('\n').length);
        expect(stored).not.toContain('ENTITY');

        const u = await newUser('wsdl_review_dtd');
        const refused = [
          `<!DOCTYPE x [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>`,
          `<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">]>`,
          `<!DOCTYPE x [<!ENTITY ok "fine">]>`,
        ];
        for (const dt of refused) {
          const ent = /ENTITY (\w+)/.exec(dt)![1];
          const bad = dsigStyle.replace(/<!DOCTYPE[\s\S]*?\]>/, dt).replace('neither is', `&${ent}; neither is`);
          const res = await importBundle(u, { main: 'f0', files: at(B, [['main.wsdl', main], ['ds.xsd', bad]]) });
          expect(res.status(), dt).toBe(400);
          expect((await res.json()).message, dt).toMatch(new RegExp(`DTDs are not allowed in WSDL/XSD.*&${ent};`));
        }
        await u.ctx.dispose();
      });

      // ── re-review of 1.10.22 ──
      test('N1 overloaded operations bind to their own portType operation (input @name, WSDL 1.1 §2.4.5 default names, then n-th)', async () => {
        const ovl = (named: boolean) => `<?xml version="1.0"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="${XSN}" xmlns:tns="urn:t" targetNamespace="urn:t">
  <wsdl:types><xs:schema targetNamespace="urn:t"/></wsdl:types>
  <wsdl:message name="InInt"><wsdl:part name="a" type="xs:int"/></wsdl:message>
  <wsdl:message name="InStr"><wsdl:part name="s" type="xs:string"/><wsdl:part name="d" type="xs:date"/></wsdl:message>
  <wsdl:message name="Out"><wsdl:part name="r" type="xs:int"/></wsdl:message>
  <wsdl:portType name="PT">
    <wsdl:operation name="Add"><wsdl:input${named ? ' name="AddInt"' : ''} message="tns:InInt"/></wsdl:operation>
    <wsdl:operation name="Add"><wsdl:input message="tns:InStr"/><wsdl:output message="tns:Out"/></wsdl:operation>
  </wsdl:portType>
  <wsdl:binding name="B" type="tns:PT"><soap:binding style="rpc" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="Add"><soap:operation soapAction="s"/><wsdl:input${named ? ' name="AddRequest"' : ''}><soap:body use="literal" namespace="urn:r"/></wsdl:input></wsdl:operation>
    <wsdl:operation name="Add"><soap:operation soapAction="i"/><wsdl:input${named ? ' name="AddInt"' : ''}><soap:body use="literal" namespace="urn:r"/></wsdl:input></wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="S"><wsdl:port name="P" binding="tns:B"><soap:address location="http://h.test/s"/></wsdl:port></wsdl:service>
</wsdl:definitions>`;
        // named: the binding lists the string overload first (AddRequest = the default input name of a request-response op)
        for (const [named, strKey, intKey] of [[true, 'S/P#Add', 'S/P#Add~2'], [false, 'S/P#Add~2', 'S/P#Add']] as const) {
          const { reqs, set } = await imported(ovl(named));
          const byKey = (k: string) => reqs.find((r: any) => r.settings?.schema?.operation === k);
          expect(payloadOf(byKey(strKey).body.raw), `${named}`).toMatch(/<s>[\s\S]*<d>/);
          expect(payloadOf(byKey(intKey).body.raw), `${named}`).toMatch(/<a>/);
          const as = (k: string) => ({ root: set.operations[k].root ?? set.root, files: set.files });
          expect(await lint(as(strKey), '<r:Add xmlns:r="urn:r"><s>x</s><d>2026-12-10</d></r:Add>'), `${named}`).toEqual([]);
          expect(await lint(as(intKey), '<r:Add xmlns:r="urn:r"><a>1</a></r:Add>'), `${named}`).toEqual([]);
          expect((await lint(as(intKey), '<r:Add xmlns:r="urn:r"><s>x</s><d>2026-12-10</d></r:Add>')).join(), `${named}`).toMatch(/not expected/);
        }
      });

      test('N2 an ASMX DataSet (<s:element ref="s:schema"/><s:any/>) no longer makes the schema set uncompilable', async () => {
        const asmx = `<?xml version="1.0" encoding="utf-8"?>
<wsdl:definitions xmlns:s="${XSN}" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:tns="http://tempuri.org/" targetNamespace="http://tempuri.org/" xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/">
  <wsdl:types><s:schema elementFormDefault="qualified" targetNamespace="http://tempuri.org/">
    <s:element name="GetOrders"><s:complexType><s:sequence><s:element name="customerId" type="s:int"/></s:sequence></s:complexType></s:element>
    <s:element name="SaveOrders"><s:complexType><s:sequence><s:element minOccurs="0" name="ds"><s:complexType><s:sequence><s:element ref="s:schema"/><s:any/></s:sequence></s:complexType></s:element></s:sequence></s:complexType></s:element>
  </s:schema></wsdl:types>
  <wsdl:message name="GetIn"><wsdl:part name="parameters" element="tns:GetOrders"/></wsdl:message>
  <wsdl:message name="SaveIn"><wsdl:part name="parameters" element="tns:SaveOrders"/></wsdl:message>
  <wsdl:portType name="OrdersSoap"><wsdl:operation name="GetOrders"><wsdl:input message="tns:GetIn"/></wsdl:operation><wsdl:operation name="SaveOrders"><wsdl:input message="tns:SaveIn"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="OrdersSoap" type="tns:OrdersSoap"><soap:binding transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="GetOrders"><soap:operation soapAction="http://tempuri.org/GetOrders" style="document"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation>
    <wsdl:operation name="SaveOrders"><soap:operation soapAction="http://tempuri.org/SaveOrders" style="document"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
  <wsdl:service name="Orders"><wsdl:port name="OrdersSoap" binding="tns:OrdersSoap"><soap:address location="http://asmx.test/Orders.asmx"/></wsdl:port></wsdl:service>
</wsdl:definitions>`;
        const { set } = await imported(asmx);
        expect(await lint(set, '<GetOrders xmlns="http://tempuri.org/"><customerId>1</customerId></GetOrders>')).toEqual([]);
        expect((await lint(set, '<GetOrders xmlns="http://tempuri.org/"><customerId>abc</customerId></GetOrders>')).join()).toMatch(/'abc' is not a valid value/);
        const ds = `<SaveOrders xmlns="http://tempuri.org/"><ds><xs:schema xmlns:xs="${XSN}" id="NewDataSet"><xs:element name="x"/></xs:schema><other xmlns="">1</other></ds></SaveOrders>`;
        expect((await lint(set, ds)).join()).not.toMatch(/did not compile|schema'/);
      });

      test('N3 a bundled or inline copy of a well-known namespace wins over the built-in one (no duplicate components)', async () => {
        const DSN = 'http://www.w3.org/2000/09/xmldsig#';
        const DS_URL = 'http://www.w3.org/TR/2002/REC-xmldsig-core-20020212/xmldsig-core-schema.xsd';
        const ownDs = `<xs:schema xmlns:xs="${XSN}" xmlns:ds="${DSN}" targetNamespace="${DSN}" elementFormDefault="qualified"><xs:simpleType name="CryptoBinary"><xs:restriction base="xs:string"><xs:maxLength value="4"/></xs:restriction></xs:simpleType><xs:element name="KeyName" type="ds:CryptoBinary"/><xs:element name="Signature" type="xs:string"/></xs:schema>`;
        const saml = `<xs:schema xmlns:xs="${XSN}" xmlns:ds="${DSN}" targetNamespace="urn:saml" elementFormDefault="qualified"><xs:import namespace="${DSN}" schemaLocation="xmldsig-core-schema.xsd"/><xs:element name="Assertion"><xs:complexType><xs:sequence><xs:element ref="ds:Signature" minOccurs="0"/></xs:sequence></xs:complexType></xs:element></xs:schema>`;
        const req = `<xs:schema targetNamespace="urn:t" elementFormDefault="qualified" xmlns:s="urn:saml" xmlns:ds="${DSN}"><xs:import namespace="urn:saml" schemaLocation="xsd/saml.xsd"/><xs:import namespace="${DSN}" schemaLocation="${DS_URL}"/><xs:element name="Req"><xs:complexType><xs:sequence><xs:element ref="s:Assertion"/><xs:element ref="ds:KeyName" minOccurs="0"/></xs:sequence></xs:complexType></xs:element></xs:schema>`;
        const body = (k: string) => `<t:Req xmlns:t="urn:t"><s:Assertion xmlns:s="urn:saml"/><ds:KeyName xmlns:ds="${DSN}">${k}</ds:KeyName></t:Req>`;
        for (const base of [B, null]) {
          const { set } = await imported(at(base, [['main.wsdl', docWsdl(req)], ['xsd/saml.xsd', saml], ['xsd/xmldsig-core-schema.xsd', ownDs]]));
          expect(await lint(set, body('AA==')), String(base)).toEqual([]);
          expect((await lint(set, body('AAAAAAAA'))).join(), String(base)).toMatch(/maxLength/);
        }
        // an inline copy of the namespace, imported elsewhere by the official URL
        const inline = `<xs:schema targetNamespace="${DSN}" xmlns:ds="${DSN}" elementFormDefault="qualified"><xs:simpleType name="CryptoBinary"><xs:restriction base="xs:base64Binary"/></xs:simpleType><xs:element name="KeyName" type="ds:CryptoBinary"/></xs:schema>`
          + req.replace(/<xs:import namespace="urn:saml"[^>]*>/, '').replace('<xs:element ref="s:Assertion"/>', '');
        const { set } = await imported(at(B, [['main.wsdl', docWsdl(inline)]]));
        expect(await lint(set, `<t:Req xmlns:t="urn:t"><ds:KeyName xmlns:ds="${DSN}">AA==</ds:KeyName></t:Req>`)).toEqual([]);
      });

      test('N5 comments and PIs inside a DOCTYPE internal subset (quotes, ], >) are skipped by the DOCTYPE scanner', async () => {
        const xs = `<?xml version="1.0"?>\n<!DOCTYPE schema [\n<!-- it's ]> -->\n<?pi "]>" ?>\n<!ENTITY % p ''>\n]>\n<xs:schema xmlns:xs="${XSN}" targetNamespace="urn:ds" elementFormDefault="qualified"><xs:element name="Req" type="xs:int"/></xs:schema>`;
        const main = docWsdl(IMPORT_A('ds.xsd').replace('urn:a', 'urn:ds'), '<wsdl:part name="p" xmlns:d="urn:ds" element="d:Req"/>');
        const { set } = await imported(at(B, [['main.wsdl', main], ['ds.xsd', xs]]));
        expect(await lint(set, '<d:Req xmlns:d="urn:ds">1</d:Req>')).toEqual([]);
      });

      test('N6 sample bodies: about 20 KB each, 2 MB for the whole import, with a warning when the total is hit', async () => {
        test.setTimeout(90_000);
        const levels = Array.from({ length: 8 }, (_, i) => `<xs:complexType name="T${i}"><xs:sequence>${Array.from({ length: 8 }, (_, k) => `<xs:element name="e${k}" type="${i < 7 ? `tns:T${i + 1}` : 'xs:string'}"/>`).join('')}</xs:sequence></xs:complexType>`).join('');
        const n = 200;
        const ops = Array.from({ length: n }, (_, i) => i);
        const w = `<?xml version="1.0"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="${XSN}" xmlns:tns="urn:t" targetNamespace="urn:t">
  <wsdl:types><xs:schema targetNamespace="urn:t" elementFormDefault="qualified">${levels}${ops.map((i) => `<xs:element name="Op${i}" type="tns:T0"/>`).join('')}</xs:schema></wsdl:types>
  ${ops.map((i) => `<wsdl:message name="M${i}"><wsdl:part name="p" element="tns:Op${i}"/></wsdl:message>`).join('')}
  <wsdl:portType name="PT">${ops.map((i) => `<wsdl:operation name="Op${i}"><wsdl:input message="tns:M${i}"/></wsdl:operation>`).join('')}</wsdl:portType>
  <wsdl:binding name="B" type="tns:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>${ops.map((i) => `<wsdl:operation name="Op${i}"><soap:operation soapAction="${i}"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation>`).join('')}</wsdl:binding>
  <wsdl:service name="S"><wsdl:port name="P" binding="tns:B"><soap:address location="http://h.test/s"/></wsdl:port></wsdl:service>
</wsdl:definitions>`;
        const { reqs, warnings } = await imported(w);
        const sizes = reqs.map((r: any) => (r.body.raw as string).length);
        expect(Math.max(...sizes)).toBeLessThan(25 * 1024);
        expect(sizes.reduce((a: number, b: number) => a + b, 0)).toBeLessThan(2.1 * 1024 * 1024);
        expect(warnings.map((x) => x.message).join('\n')).toMatch(/sample bodies .*2 MB/);
        expect(reqs.filter((r: any) => (r.body.raw as string).includes('<!-- sample body not generated')).length).toBeGreaterThan(0);
      });

      test('N7 SwA without parts=: a part named by mime:content is an attachment, not a body part', async () => {
        const w = dwsdl({ style: 'rpc', parts: '<wsdl:part name="id" type="xs:int"/><wsdl:part name="file" type="xs:base64Binary"/>' })
          .replace('<wsdl:input><soap:body use="literal"/></wsdl:input>', '<wsdl:input><mime:multipartRelated xmlns:mime="http://schemas.xmlsoap.org/wsdl/mime/"><mime:part><soap:body use="literal" namespace="urn:swa"/></mime:part><mime:part><mime:content part="file" type="application/octet-stream"/></mime:part></mime:multipartRelated></wsdl:input>');
        const { set, reqs } = await imported(w);
        const body = payloadOf(reqs[0].body.raw);
        expect(body).toMatch(/<ns1:Submit xmlns:ns1="urn:swa">\s*<id>/);
        expect(body).not.toContain('<file>');
        expect(await lint(set, '<s:Submit xmlns:s="urn:swa"><id>1</id></s:Submit>')).toEqual([]);
      });

      test('N8 an rpc wrapper whose QName a schema declares with another shape is not validatable (no false error)', async () => {
        const other = await imported(dwsdl({ style: 'rpc', bodyNs: 'urn:r', types: '<xs:schema targetNamespace="urn:r"><xs:element name="Submit" type="xs:string"/></xs:schema>', parts: '<wsdl:part name="n" type="xs:int"/>' }));
        expect(Object.values(other.set.operations)[0]).toMatchObject({ unvalidatable: expect.stringMatching(/\{urn:r\}Submit.*another shape/) });
        const same = await imported(dwsdl({ style: 'rpc', bodyNs: 'urn:r', types: '<xs:schema targetNamespace="urn:r"><xs:element name="Submit"><xs:complexType><xs:sequence><xs:element name="n" type="xs:int"/></xs:sequence></xs:complexType></xs:element></xs:schema>', parts: '<wsdl:part name="n" type="xs:int"/>' }));
        expect(Object.values(same.set.operations)[0]).not.toHaveProperty('unvalidatable');
      });

      test('N9 upload: a relative well-known file name (xmldsig-core-schema.xsd) left out of the upload uses the built-in; a namespace-only import nothing provides is a warning', async () => {
        const DSN = 'http://www.w3.org/2000/09/xmldsig#';
        const types = `<xs:schema targetNamespace="urn:t" elementFormDefault="qualified" xmlns:ds="${DSN}"><xs:import namespace="${DSN}" schemaLocation="xsd/xmldsig-core-schema.xsd"/><xs:import namespace="urn:nowhere"/><xs:element name="Req"><xs:complexType><xs:sequence><xs:element ref="ds:KeyName"/></xs:sequence></xs:complexType></xs:element></xs:schema>`;
        const { set, warnings } = await imported(docWsdl(types));
        expect(await lint(set, `<t:Req xmlns:t="urn:t"><ds:KeyName xmlns:ds="${DSN}">k</ds:KeyName></t:Req>`)).toEqual([]);
        expect(warnings.map((w) => w.message).join('\n')).toMatch(/urn:nowhere/);
      });

      test('N10 soap:body parts="" means no body parts; parts= naming an unknown part is a warning', async () => {
        const two = (partsAttr: string) => docWsdl('<xs:schema targetNamespace="urn:t" elementFormDefault="qualified"><xs:element name="A" type="xs:int"/><xs:element name="B" type="xs:int"/></xs:schema>', '<wsdl:part name="a" xmlns:t="urn:t" element="t:A"/><wsdl:part name="b" xmlns:t="urn:t" element="t:B"/>')
          .replace('<soap:body use="literal"/>', `<soap:body ${partsAttr} use="literal"/>`);
        const none = await imported(two('parts=""'));
        expect(Object.values(none.set.operations)[0]).toMatchObject({ bodyParts: 0, inputElement: null });
        const b = await imported(two('parts=" b  "'));
        expect(Object.values(b.set.operations)[0]).toMatchObject({ bodyParts: 1, inputElement: { ns: 'urn:t', local: 'B' } });
        const nope = await imported(two('parts="b nope"'));
        expect(nope.warnings.map((w) => w.message).join('\n')).toMatch(/nope/);
      });

      test('N16 a set stored before 1.10.20 (port#operation keys) is rebuilt from its stored files when it is read', async () => {
        const dbPath = process.env.REQSPACE_E2E_DB_PATH;
        test.skip(!dbPath || !fs.existsSync(dbPath) || (process.env.DB_TYPE || 'sqlite') !== 'sqlite', 'needs the e2e SQLite file');
        const u = await newUser('wsdl_review_old');
        const res = await importBundle(u, { main: 'f0', files: [{ id: 'f0', name: 'r.wsdl', content: docWsdl('<xs:schema targetNamespace="urn:t" elementFormDefault="qualified"><xs:element name="Req" type="xs:int"/></xs:schema>') }] });
        const { collectionId } = await res.json();
        const [schema] = await (await u.ctx.get(`/api/collections/${collectionId}/schemas`)).json();
        // what 1.10.19 stored: operations keyed port#operation
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const Database = require(path.join(__dirname, '..', '..', '..', 'server', 'node_modules', 'better-sqlite3'));
        const db = new Database(dbPath!);
        try {
          const row = db.prepare('SELECT validation FROM api_schemas WHERE id = ?').get(schema.id);
          const v = JSON.parse(row.validation);
          v.operations = Object.fromEntries(Object.entries(v.operations).map(([k, o]) => [k.replace(/^[^/]*\//, ''), o]));
          delete v.format;
          db.prepare('UPDATE api_schemas SET validation = ?, sha256 = ? WHERE id = ?').run(JSON.stringify(v), 'b'.repeat(64), schema.id);
        } finally { db.close(); }
        const got = await u.ctx.get(`/api/schemas/${schema.id}/validation`);
        expect(Object.keys((await got.json()).operations)).toEqual(['S/P#Submit']);
        expect(got.headers().etag).not.toBe(`"${'b'.repeat(64)}"`);
        await u.ctx.dispose();
      });

      test('N9 the Import dialog test-compiles the schema once and warns when Validate cannot use it', async ({ page }) => {
        await openWsdl(page, 'wsdl_review_probe');
        await page.getByTestId('import-wsdl-text').fill(docWsdl('<xs:schema targetNamespace="urn:t" xmlns:t="urn:t" elementFormDefault="qualified"><xs:element name="Req" type="t:Nope"/></xs:schema>'));
        await page.getByTestId('import-submit').click();
        await expect(page.getByTestId('import-wsdl-warning')).toContainText(/could not be compiled/, { timeout: 30_000 });
        // EXPLORE-R3-WSDL-5: the compiler's {urn:t}Nope is shown without the {namespace}
        await expect(page.getByTestId('import-wsdl-warning')).not.toContainText('{urn:t}');
      });
    });
  });

  // ── WSDL-REFRESH: fetch the WSDL again, review the diff, apply it in one step ──
  test.describe('WSDL-REFRESH', () => {
    const OLD_ADDR = 'http://legacy.example.test/q';
    const NEW_ADDR = 'https://api.example.test/v2/q';
    /** v1: GetQuote, GetLegacy, Ping at OLD_ADDR. v2 (all on): GetQuote changed, GetLegacy removed, Subscribe added, Ping unchanged. */
    const refreshWsdl = (o: { address?: string; quoteAction?: string; legacy?: boolean; subscribe?: boolean; currency?: boolean; port?: string } = {}) => {
      const legacy = o.legacy ?? true;
      const op = (name: string, action: string, msg: string) => ({
        pt: `<wsdl:operation name="${name}"><wsdl:input message="q:${msg}"/></wsdl:operation>`,
        b: `<wsdl:operation name="${name}"><soap:operation soapAction="${action}"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation>`,
      });
      const ops = [op('GetQuote', o.quoteAction ?? 'urn:GetQuote', 'QIn'), ...(legacy ? [op('GetLegacy', 'urn:GetLegacy', 'LIn')] : []), op('Ping', 'urn:Ping', 'PIn'), ...(o.subscribe ? [op('Subscribe', 'urn:Subscribe', 'SIn')] : [])];
      return `<?xml version="1.0"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:rq" targetNamespace="urn:rq" name="RefreshSvc">
  <wsdl:types><xs:schema targetNamespace="urn:rq" elementFormDefault="qualified">
    <xs:element name="GetQuote"><xs:complexType><xs:sequence><xs:element name="symbol" type="xs:string"/>${o.currency ? '<xs:element name="currency" type="xs:string" minOccurs="0"/>' : ''}</xs:sequence></xs:complexType></xs:element>
    <xs:element name="Legacy"><xs:complexType><xs:sequence><xs:element name="id" type="xs:int"/></xs:sequence></xs:complexType></xs:element>
    <xs:element name="Ping" type="xs:string"/>
    <xs:element name="Subscribe"><xs:complexType><xs:sequence><xs:element name="topic" type="xs:string"/></xs:sequence></xs:complexType></xs:element>
  </xs:schema></wsdl:types>
  <wsdl:message name="QIn"><wsdl:part name="parameters" element="q:GetQuote"/></wsdl:message>
  <wsdl:message name="LIn"><wsdl:part name="parameters" element="q:Legacy"/></wsdl:message>
  <wsdl:message name="PIn"><wsdl:part name="parameters" element="q:Ping"/></wsdl:message>
  <wsdl:message name="SIn"><wsdl:part name="parameters" element="q:Subscribe"/></wsdl:message>
  <wsdl:portType name="PT">${ops.map((x) => x.pt).join('')}</wsdl:portType>
  <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>${ops.map((x) => x.b).join('')}</wsdl:binding>
  <wsdl:service name="S"><wsdl:port name="${o.port ?? 'P'}" binding="q:B"><soap:address location="${o.address ?? OLD_ADDR}"/></wsdl:port></wsdl:service>
</wsdl:definitions>`;
    };
    const V2 = { address: NEW_ADDR, quoteAction: 'urn:v2/GetQuote', legacy: false, subscribe: true, currency: true };
    const SRC = 'https://wsdl-refresh.example.test/svc/q.wsdl?wsdl';
    const files = (text: string) => ({ main: 'f0', files: [{ id: 'f0', name: 'q.wsdl', url: SRC, content: text }] });

    /** Imports v1, adds "GetQuote (2)" and edits it (a value and a header); renames GetQuote and gives it a script (not edits). */
    async function setup(prefix: string, shared = false) {
      let u = await newUser(prefix);
      if (shared) { // a team workspace, so a teammate can be added
        const ws = await (await u.ctx.post('/api/workspaces', { data: { name: uniq('team') } })).json();
        u = { ctx: u.ctx, wsId: ws.id ?? ws._id };
      }
      const imp = await importBundle(u, { ...files(refreshWsdl()), sourceUrl: SRC });
      expect(imp.status(), await imp.text()).toBe(200);
      const { collectionId, schemaId } = await imp.json();
      const add = await u.ctx.post(`/api/schemas/${schemaId}/requests`, { data: { operations: ['S/P#GetQuote'], folderId: 'auto' } });
      expect(add.status(), await add.text()).toBe(201);
      const reqs = await requestsOf(u, collectionId);
      const byName = (n: string) => reqs.find((r) => r.name === n)!;
      const edited = byName('GetQuote (2)');
      expect(edited.settings.schema.generated?.hash, 'New SOAP request stores the generated hash').toMatch(/^[0-9a-f]{64}$/);
      expect(byName('GetQuote').settings.schema.generated?.hash, 'Import stores the generated hash').toMatch(/^[0-9a-f]{64}$/);
      const raw = edited.body.raw.replace(/(<(\w+):symbol>)[^<]*(<!--[^>]*-->)?/, '$1MSFT');
      expect(raw).toContain('MSFT');
      expect((await u.ctx.put(`/api/requests/${edited._id}`, { data: { body: { ...edited.body, raw }, headers: [...edited.headers, { key: 'X-Trace', value: '1', enabled: true }] } })).status()).toBe(200);
      const plain = byName('GetQuote');
      expect((await u.ctx.put(`/api/requests/${plain._id}`, { data: { name: 'GetQuote main', testScript: 'pm.test("x", () => {});' } })).status()).toBe(200);
      // An older request without the stored hash: compared with the sample rebuilt from the stored files.
      const ping = byName('Ping');
      expect((await u.ctx.put(`/api/requests/${ping._id}`, { data: { settings: { schema: { id: ping.settings.schema.id, operation: ping.settings.schema.operation } } } })).status()).toBe(200);
      return { u, collectionId, schemaId: schemaId as string, ids: { plain: plain._id, edited: edited._id, ping: ping._id, legacy: byName('GetLegacy')._id } };
    }
    const schemaRow = async (u: { ctx: APIRequestContext }, collectionId: string) => (await (await u.ctx.get(`/api/collections/${collectionId}/schemas`)).json())[0];

    test('preview diffs by operation key: changed / added / removed / same, address change, edited requests (stored hash or rebuilt sample)', async () => {
      const { u, collectionId, schemaId, ids } = await setup('wsdl_refresh_preview');
      const before = await schemaRow(u, collectionId);
      expect(before).toMatchObject({ sourceKind: 'url' });
      expect(before.refreshedAt, 'EXPLORE-R3-WSDL-4: the import is the first refresh').toBeTruthy();
      const res = await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: { ...files(refreshWsdl(V2)), sourceUrl: SRC } });
      expect(res.status(), await res.text()).toBe(200);
      const p = await res.json();
      expect(p.same).toBe(false);
      expect(p.previewId).toBeTruthy();
      expect(p.baseSha256).toBe(before.sha256);
      expect(p.counts).toEqual({ changed: 1, added: 1, removed: 1, same: 1 });
      const op = (name: string) => p.operations.find((o: any) => o.name === name);
      expect(op('GetQuote')).toMatchObject({ key: 'S/P#GetQuote', status: 'changed' });
      expect(op('GetQuote').changes.map((c: any) => c.kind)).toEqual(expect.arrayContaining(['soapAction', 'schema']));
      expect(op('GetQuote').changes.find((c: any) => c.kind === 'soapAction')).toMatchObject({ from: 'urn:GetQuote', to: 'urn:v2/GetQuote' });
      expect(op('Subscribe').status).toBe('added');
      expect(op('GetLegacy').status).toBe('removed');
      expect(op('Ping').status).toBe('same');
      expect(p.ports).toEqual([expect.objectContaining({ service: 'S', port: 'P', oldAddress: OLD_ADDR, newAddress: NEW_ADDR, addressChanged: true })]);
      const rq = (id: string) => p.requests.find((r: any) => r.id === id);
      expect(rq(ids.plain), 'a rename and a script are not edits').toMatchObject({ status: 'changed', edited: false, urlIsOldAddress: true });
      expect(rq(ids.edited)).toMatchObject({ status: 'changed', edited: true });
      expect(rq(ids.edited).editedParts).toEqual(expect.arrayContaining(['body', 'headers']));
      expect(rq(ids.ping), 'no stored hash: the rebuilt sample decides').toMatchObject({ status: 'same', edited: false });
      expect(rq(ids.legacy)).toMatchObject({ status: 'removed' });
      // Nothing changed yet.
      expect((await schemaRow(u, collectionId)).sha256).toBe(before.sha256);
      await u.ctx.dispose();
    });

    test('apply: unedited regenerated, edited overwritten keeping values and headers (snapshot first), removed deleted, added created, endpoints moved, schema replaced; a stale apply is 409', async () => {
      const { u, collectionId, schemaId, ids } = await setup('wsdl_refresh_apply');
      const before = await schemaRow(u, collectionId);
      const p = await (await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: { ...files(refreshWsdl(V2)), sourceUrl: SRC } })).json();
      const res = await u.ctx.post(`/api/schemas/${schemaId}/refresh/apply`, { data: { previewId: p.previewId, baseSha256: p.baseSha256, options: { removed: 'delete' } } });
      expect(res.status(), await res.text()).toBe(200);
      const out = await res.json();
      expect(out.summary).toMatchObject({ updated: 2, created: 1, kept: 0, removed: 1, removedMode: 'delete', snapshots: 1 });
      const reqs = await requestsOf(u, collectionId);
      const byId = (id: string) => reqs.find((r) => r._id === id);
      const plain = byId(ids.plain);
      expect(plain.name).toBe('GetQuote main');
      expect(plain.testScript).toContain('pm.test');
      expect(plain.url).toBe(NEW_ADDR);
      expect(plain.body.raw).toContain('currency');
      expect(plain.headers.find((h: any) => h.key === 'SOAPAction').value).toBe('"urn:v2/GetQuote"');
      const edited = byId(ids.edited);
      expect(edited.body.raw).toMatch(/<(\w+):symbol>MSFT<\/\1:symbol>/);
      expect(edited.body.raw).toContain('currency');
      expect(edited.headers.find((h: any) => h.key === 'X-Trace')?.value).toBe('1');
      expect(edited.headers.find((h: any) => h.key === 'SOAPAction').value).toBe('"urn:v2/GetQuote"');
      expect(byId(ids.ping).url, 'endpoint still the old address: moved').toBe(NEW_ADDR);
      expect(byId(ids.legacy), 'removed operation: deleted by default').toBeUndefined();
      const sub = reqs.find((r) => r.name === 'Subscribe');
      expect(sub?.settings.schema).toMatchObject({ id: schemaId, operation: 'S/P#Subscribe' });
      expect(sub?.folderId).toBe(plain.folderId);
      const snaps = (await (await u.ctx.get(`/api/workspaces/${u.wsId}/snapshots`)).json()) as any[];
      expect(snaps.filter((s) => s.requestId === ids.edited).map((s) => s.name)).toEqual([expect.stringMatching(/^Before WSDL refresh · /)]);
      const after = await schemaRow(u, collectionId);
      expect(after.sha256).not.toBe(before.sha256);
      expect(after.refreshedAt).toBeTruthy();
      expect(after.refreshedBy).toBeTruthy();
      const activity = JSON.stringify(await (await u.ctx.get(`/api/workspaces/${u.wsId}/activity`)).json());
      expect(activity).toContain('schema.refresh');
      // Applying the same preview again: the stored WSDL is no longer its base.
      const again = await u.ctx.post(`/api/schemas/${schemaId}/refresh/apply`, { data: { previewId: p.previewId, baseSha256: p.baseSha256 } });
      expect(again.status()).toBe(409);
      await u.ctx.dispose();
    });

    test('SOAP-REFRESH-DEFAULT an apply that names no option keeps a removed operation\'s request and marks it (Delete only when chosen)', async () => {
      const { u, collectionId, schemaId, ids } = await setup('wsdl_refresh_default');
      const p = await (await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: files(refreshWsdl(V2)) })).json();
      const res = await u.ctx.post(`/api/schemas/${schemaId}/refresh/apply`, { data: { previewId: p.previewId, baseSha256: p.baseSha256 } });
      expect(res.status(), await res.text()).toBe(200);
      expect((await res.json()).summary).toMatchObject({ removed: 1, removedMode: 'mark' });
      expect((await requestsOf(u, collectionId)).find((r) => r._id === ids.legacy), 'kept').toBeTruthy();
      await u.ctx.dispose();
    });

    test('apply options: Create new / Keep mine, removed moved to Obsolete or marked, no new requests; an unknown preview is 409', async () => {
      const { u, collectionId, schemaId, ids } = await setup('wsdl_refresh_opts');
      const p = await (await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: files(refreshWsdl(V2)) })).json();
      const editedBefore = (await requestsOf(u, collectionId)).find((r) => r._id === ids.edited);
      const res = await u.ctx.post(`/api/schemas/${schemaId}/refresh/apply`, { data: {
        previewId: p.previewId, baseSha256: p.baseSha256, decisions: { [ids.edited]: 'new' },
        options: { removed: 'obsolete', createNew: false, endpoints: false, backup: false },
      } });
      expect(res.status(), await res.text()).toBe(200);
      const reqs = await requestsOf(u, collectionId);
      const edited = reqs.find((r) => r._id === ids.edited);
      expect(edited.body.raw, 'Create new leaves the request as it was').toBe(editedBefore.body.raw);
      const copy = reqs.find((r) => r.name === 'GetQuote (2) (updated)');
      expect(copy?.body.raw).toContain('currency');
      expect(copy?.folderId).toBe(edited.folderId);
      expect(reqs.find((r) => r.name === 'Subscribe'), 'createNew off').toBeUndefined();
      expect(reqs.find((r) => r._id === ids.ping).url, 'endpoints off').toBe(OLD_ADDR);
      const legacy = reqs.find((r) => r._id === ids.legacy);
      const folders = (await (await u.ctx.get(`/api/collections/${collectionId}/folders`)).json()) as any[];
      expect(folders.find((f) => f._id === legacy.folderId)?.name).toBe('Obsolete');
      expect((await (await u.ctx.get(`/api/workspaces/${u.wsId}/snapshots`)).json()).length, 'backup off').toBe(0);

      // Keep mine + mark: a second refresh back to v1 (GetQuote changed again, Subscribe has no request, GetLegacy added back).
      const p2 = await (await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: files(refreshWsdl({ address: NEW_ADDR, legacy: false })) })).json();
      const r2 = await u.ctx.post(`/api/schemas/${schemaId}/refresh/apply`, { data: { previewId: p2.previewId, baseSha256: p2.baseSha256, decisions: { [ids.edited]: 'keep' }, options: { removed: 'mark', createNew: false } } });
      expect(r2.status(), await r2.text()).toBe(200);
      const reqs2 = await requestsOf(u, collectionId);
      expect(reqs2.find((r) => r._id === ids.edited).body.raw, 'Keep mine').toBe(editedBefore.body.raw);
      expect((await u.ctx.post(`/api/schemas/${schemaId}/refresh/apply`, { data: { previewId: 'no-such-preview', baseSha256: p2.baseSha256 } })).status()).toBe(409);
      await u.ctx.dispose();
    });

    test('RF-1 a renamed port keeps every request; a removed operation whose request has a script is kept unless the review confirms it', async () => {
      const { u, collectionId, schemaId, ids } = await setup('wsdl_refresh_rf1');
      const count = (await requestsOf(u, collectionId)).length;
      // WCF BasicHttpBinding_I... -> BasicHttpsBinding_I...: nothing removed, nothing added, nothing deleted.
      const p = await (await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: files(refreshWsdl({ port: 'P_https' })) })).json();
      expect(p.counts).toEqual({ changed: 0, added: 0, removed: 0, same: 3 });
      const a = await u.ctx.post(`/api/schemas/${schemaId}/refresh/apply`, { data: { previewId: p.previewId, baseSha256: p.baseSha256 } });
      expect(a.status(), await a.text()).toBe(200);
      const reqs = await requestsOf(u, collectionId);
      expect(reqs.length).toBe(count);
      expect(reqs.find((r) => r._id === ids.plain).settings.schema.operation).toBe('S/P_https#GetQuote');
      // GetLegacy removed: its request has a test script, so the default Delete keeps it unless the review confirms it.
      expect((await u.ctx.put(`/api/requests/${ids.legacy}`, { data: { testScript: 'pm.test("mine", () => {});' } })).status()).toBe(200);
      const p2 = await (await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: files(refreshWsdl({ port: 'P_https', legacy: false })) })).json();
      expect(p2.requests.find((r: any) => r.id === ids.legacy)).toMatchObject({ status: 'removed', scripts: true, confirmDelete: true });
      const b = await (await u.ctx.post(`/api/schemas/${schemaId}/refresh/apply`, { data: { previewId: p2.previewId, baseSha256: p2.baseSha256, options: { removed: 'delete' } } })).json();
      expect(b.summary).toMatchObject({ removed: 1, protected: 1 });
      expect((await requestsOf(u, collectionId)).find((r) => r._id === ids.legacy), 'not confirmed: kept').toBeTruthy();
      await u.ctx.dispose();
    });

    test('RF-1 a removed operation: a confirmed request with a snapshot is deleted, a plain one by default', async () => {
      const { u, collectionId, schemaId, ids } = await setup('wsdl_refresh_rf1b');
      const add = await u.ctx.post(`/api/schemas/${schemaId}/requests`, { data: { operations: ['S/P#GetLegacy'], folderId: 'auto' } });
      expect(add.status(), await add.text()).toBe(201);
      const second = (await requestsOf(u, collectionId)).find((r) => r.name === 'GetLegacy (2)');
      const snap = await u.ctx.post(`/api/requests/${second._id}/snapshots`, { data: { name: 'kept', request: { method: 'POST', url: second.url, headers: [], body: second.body }, response: { status: 200, statusText: 'OK', headers: {}, body: '', responseTime: 1, size: 0 } } });
      expect(snap.status(), await snap.text()).toBe(201);
      const p = await (await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: files(refreshWsdl({ legacy: false })) })).json();
      expect(p.requests.find((r: any) => r.id === second._id)).toMatchObject({ snapshots: 1, confirmDelete: true });
      expect(p.requests.find((r: any) => r.id === ids.legacy)).toMatchObject({ confirmDelete: false });
      const a = await (await u.ctx.post(`/api/schemas/${schemaId}/refresh/apply`, { data: { previewId: p.previewId, baseSha256: p.baseSha256, decisions: { [second._id]: 'delete' }, options: { removed: 'delete' } } })).json();
      expect(a.summary).toMatchObject({ removed: 2, protected: 0 });
      const after = await requestsOf(u, collectionId);
      expect(after.find((r) => r._id === ids.legacy), 'plain unedited request: the default Delete').toBeUndefined();
      expect(after.find((r) => r._id === second._id), 'confirmed').toBeUndefined();
      await u.ctx.dispose();
    });

    test('RF-9 the backup is saved even at 50 snapshots; UX P2-15 an endpoint is not "updated" when the address did not change', async () => {
      const { u, collectionId, schemaId, ids } = await setup('wsdl_refresh_rf9');
      const edited = (await requestsOf(u, collectionId)).find((r) => r._id === ids.edited);
      for (let i = 0; i < 50; i++) {
        const s = await u.ctx.post(`/api/requests/${ids.edited}/snapshots`, { data: { name: `s${i}`, request: { method: 'POST', url: edited.url }, response: { status: 200, statusText: 'OK', headers: {}, body: '', responseTime: 1, size: 0 } } });
        expect(s.status(), await s.text()).toBe(201);
      }
      const p = await (await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: files(refreshWsdl({ quoteAction: 'urn:v3/GetQuote' })) })).json();
      const rq = (id: string) => p.requests.find((r: any) => r.id === id);
      expect(rq(ids.ping), 'same address: nothing to move').toMatchObject({ status: 'same', urlIsOldAddress: false });
      const a = await (await u.ctx.post(`/api/schemas/${schemaId}/refresh/apply`, { data: { previewId: p.previewId, baseSha256: p.baseSha256 } })).json();
      expect(a.summary).toMatchObject({ snapshots: 1, endpoints: 0 });
      const snaps = (await (await u.ctx.get(`/api/workspaces/${u.wsId}/snapshots`)).json()) as any[];
      expect(snaps.filter((s) => s.requestId === ids.edited && /^Before WSDL refresh/.test(s.name))).toHaveLength(1);
      await u.ctx.dispose();
    });

    test('RF-8 apply is 409 when another user or session changed a reviewed request or added a linked one after the preview; nothing changes', async () => {
      const { u, collectionId, schemaId, ids } = await setup('wsdl_refresh_rf8', true);
      const mateEmail = `${uniq('rf8mate')}@example.com`;
      const mate = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
      expect((await registerApi(mate, { name: 'Mate', email: mateEmail, password: 'password123' })).status()).toBe(201);
      expect((await u.ctx.post(`/api/workspaces/${u.wsId}/members`, { data: { email: mateEmail, role: 'editor' } })).ok()).toBeTruthy();
      await acceptInvites(mate);
      const before = await schemaRow(u, collectionId);
      const reviewed = (p: any) => p.requests.map((r: any) => ({ id: r.id, updatedAt: r.updatedAt }));
      const p = await (await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: files(refreshWsdl(V2)) })).json();
      expect(p.requests.find((r: any) => r.id === ids.plain).updatedAt, 'the preview carries each request version').toBeTruthy();
      // A teammate edits a reviewed request between the preview and Apply.
      expect((await mate.put(`/api/requests/${ids.plain}`, { data: { description: 'teammate' } })).status()).toBe(200);
      const res = await u.ctx.post(`/api/schemas/${schemaId}/refresh/apply`, { data: { previewId: p.previewId, baseSha256: p.baseSha256, requests: reviewed(p) } });
      expect(res.status(), await res.text()).toBe(409);
      expect((await res.json()).code).toBe('REQUESTS_CHANGED');
      expect((await schemaRow(u, collectionId)).sha256, 'nothing applied').toBe(before.sha256);
      // A request of the WSDL added by a teammate after the preview: also drift.
      const p2 = await (await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: files(refreshWsdl(V2)) })).json();
      expect((await mate.post(`/api/schemas/${schemaId}/requests`, { data: { operations: ['S/P#Ping'], folderId: 'auto' } })).status()).toBe(201);
      const r2 = await u.ctx.post(`/api/schemas/${schemaId}/refresh/apply`, { data: { previewId: p2.previewId, baseSha256: p2.baseSha256, requests: reviewed(p2) } });
      expect(r2.status()).toBe(409);
      // CONFLICT-SESSION: my edit from another client session (my Electron app, another device) is drift too.
      const mine = { 'X-Client-Session': 'rf8-this-browser-0123456789' };
      const p3 = await (await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: files(refreshWsdl(V2)) })).json();
      expect((await u.ctx.put(`/api/requests/${ids.plain}`, { data: { description: 'other device' }, headers: { 'X-Client-Session': 'rf8-other-device-01234567' } })).status()).toBe(200);
      const r3 = await u.ctx.post(`/api/schemas/${schemaId}/refresh/apply`, { data: { previewId: p3.previewId, baseSha256: p3.baseSha256, requests: reviewed(p3) }, headers: mine });
      expect(r3.status(), await r3.text()).toBe(409);
      // ...but an edit and a new request from this same session after the preview are not: applied.
      const p4 = await (await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: files(refreshWsdl(V2)) })).json();
      expect((await u.ctx.put(`/api/requests/${ids.plain}`, { data: { description: 'mine' }, headers: mine })).status()).toBe(200);
      expect((await u.ctx.post(`/api/schemas/${schemaId}/requests`, { data: { operations: ['S/P#Ping'], folderId: 'auto' }, headers: mine })).status()).toBe(201);
      const r4 = await u.ctx.post(`/api/schemas/${schemaId}/refresh/apply`, { data: { previewId: p4.previewId, baseSha256: p4.baseSha256, requests: reviewed(p4) }, headers: mine });
      expect(r4.status(), await r4.text()).toBe(200);
      await mate.dispose();
      await u.ctx.dispose();
    });

    test('errors change nothing (invalid XML, WSDL 2.0, missing import); the same WSDL only sets Last refreshed; PATCH sets a clean source URL', async () => {
      const u = await newUser('wsdl_refresh_err');
      const { collectionId, schemaId } = await (await importBundle(u, { main: 'f0', files: [{ id: 'f0', name: 'q.wsdl', content: refreshWsdl() }] })).json();
      const before = await schemaRow(u, collectionId);
      expect(before.sourceKind).toBe('file');
      const bad = await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: files('<wsdl:definitions') });
      expect(bad.status()).toBe(400);
      const w2 = await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: files('<?xml version="1.0"?><description xmlns="http://www.w3.org/ns/wsdl" targetNamespace="urn:x"/>') });
      expect(w2.status()).toBe(400);
      expect((await w2.json()).message).toContain('WSDL 2.0');
      const missing = await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: bundle(quoteWsdl(), false) });
      expect(missing.status()).toBe(400);
      expect((await missing.json()).missingImports).toEqual(['quote.xsd']);
      const mid = await schemaRow(u, collectionId);
      expect(mid).toMatchObject({ sha256: before.sha256, refreshedAt: before.refreshedAt });

      const same = await u.ctx.post(`/api/schemas/${schemaId}/refresh/preview`, { data: files(refreshWsdl()) });
      expect(same.status(), await same.text()).toBe(200);
      expect(await same.json()).toMatchObject({ same: true });
      const after = await schemaRow(u, collectionId);
      expect(after.sha256).toBe(before.sha256);
      expect(after.refreshedAt).not.toBe(before.refreshedAt);

      const patch = await u.ctx.patch(`/api/schemas/${schemaId}`, { data: { sourceUrl: 'https://user:pw@new.example.test/q.svc?wsdl&token=SECRET' } });
      expect(patch.status(), await patch.text()).toBe(200);
      expect(await schemaRow(u, collectionId)).toMatchObject({ sourceUrl: 'https://new.example.test/q.svc?wsdl', sourceKind: 'url' });
      expect((await u.ctx.patch(`/api/schemas/${schemaId}`, { data: { sourceUrl: 'file:///etc/passwd' } })).status()).toBe(400);
      await u.ctx.dispose();
    });

    /** The UI flows: v1 imported for a user signed in on `page`, with GetQuote (2) edited (a value). */
    async function seedUi(page: Page, prefix: string, sourceUrl?: string) {
      await registerUser(page, prefix);
      const wsList = await (await page.request.get('/api/workspaces')).json();
      const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
      const imp = await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, ...(sourceUrl ? { ...files(refreshWsdl()), sourceUrl } : { main: 'f0', files: [{ id: 'f0', name: 'q.wsdl', content: refreshWsdl() }] }) } });
      expect(imp.ok(), await imp.text()).toBeTruthy();
      const { collectionId, schemaId } = await imp.json();
      const add = await page.request.post(`/api/schemas/${schemaId}/requests`, { data: { operations: ['S/P#GetQuote'], folderId: 'auto' } });
      const edited = (await add.json()).requests[0];
      const raw = edited.body.raw.replace(/(<(\w+):symbol>)[^<]*(<!--[^>]*-->)?/, '$1MSFT');
      expect((await page.request.put(`/api/requests/${edited._id}`, { data: { body: { ...edited.body, raw } } })).ok()).toBeTruthy();
      const reqs = (await (await page.request.get(`/api/collections/${collectionId}/requests`)).json()) as any[];
      await page.reload();
      await page.getByTestId('node-RefreshSvc').click();
      await page.getByTestId('node-S').click();
      await page.getByTestId('node-P').click();
      return { collectionId, schemaId, edited: edited._id as string, plain: reqs.find((r) => r.name === 'GetQuote')._id as string };
    }

    test('UI: Refresh WSDL… from the collection menu fetches the source URL here, shows the diff and applies it', async ({ page }) => {
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
      const hits: string[] = [];
      await page.route('https://wsdl-refresh.example.test/**', (route) => {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        hits.push(route.request().url());
        return route.fulfill({ status: 200, contentType: 'text/xml', headers: cors, body: refreshWsdl(V2) });
      });
      const ids = await seedUi(page, 'wsdl_refresh_ui', SRC);
      await page.getByTestId('node-RefreshSvc').click({ button: 'right' });
      await page.getByTestId('context-menu-refresh-wsdl').click();
      const dlg = page.getByTestId('wsdl-refresh-dialog');
      await expect(dlg.getByTestId('wsdl-refresh-mode-url')).toBeChecked();
      await expect(dlg.getByTestId('wsdl-refresh-url')).toHaveValue(SRC);
      await expect(dlg.getByTestId('wsdl-refresh-schema'), 'one WSDL: no picker').toHaveCount(0);
      // RF-11: a local / private address is pointed out, like Import.
      await expect(dlg.getByTestId('wsdl-refresh-local-url')).toHaveCount(0);
      await dlg.getByTestId('wsdl-refresh-url').fill('http://192.168.1.5/svc?wsdl');
      await expect(dlg.getByTestId('wsdl-refresh-local-url')).toContainText('local or private network address');
      await dlg.getByTestId('wsdl-refresh-url').fill(SRC);
      await expect(dlg.getByTestId('wsdl-refresh-local-url')).toHaveCount(0);
      await dlg.getByTestId('wsdl-refresh-check').click();
      await expect(dlg.getByTestId('wsdl-refresh-filter-changed')).toContainText('1');
      expect(hits.some((h) => h.startsWith('https://wsdl-refresh.example.test/svc/q.wsdl')), 'fetched from the browser').toBe(true);
      await expect(dlg.getByTestId('wsdl-refresh-filter-added')).toContainText('1');
      await expect(dlg.getByTestId('wsdl-refresh-filter-removed')).toContainText('1');
      await expect(dlg.getByTestId('wsdl-refresh-filter-same')).toContainText('1');
      const quote = dlg.locator('[data-testid="wsdl-refresh-op"][data-op="S/P#GetQuote"]');
      await expect(quote).toHaveAttribute('data-status', 'changed');
      await expect(quote).toContainText('urn:v2/GetQuote');
      await expect(dlg.getByTestId('wsdl-refresh-address-change')).toContainText(NEW_ADDR);
      await expect(dlg.locator(`[data-testid="wsdl-refresh-request"][data-request-id="${ids.plain}"]`).getByTestId('wsdl-refresh-auto')).toBeVisible();
      const editedRow = dlg.locator(`[data-testid="wsdl-refresh-request"][data-request-id="${ids.edited}"]`);
      await expect(editedRow.getByTestId('wsdl-refresh-decision-overwrite')).toHaveAttribute('aria-pressed', 'true');
      await editedRow.getByTestId('wsdl-refresh-show-diff').click();
      await expect(editedRow).toContainText('MSFT');
      // UX P3: code shows the characters as typed (no --> / <= ligatures).
      expect(await editedRow.locator('pre').first().evaluate((el) => getComputedStyle(el).fontVariantLigatures)).toBe('none');
      const opts = dlg.getByTestId('wsdl-refresh-options');
      // SOAP-REFRESH-DEFAULT: requests of removed operations are kept and marked unless Delete is picked.
      await expect(opts.getByTestId('wsdl-refresh-opt-removed')).toHaveValue('mark');
      await expect(opts).not.toContainText('cannot be restored');
      await expect(dlg.getByTestId('wsdl-refresh-summary-line')).toContainText('1 marked “Not in WSDL”');
      await opts.getByTestId('wsdl-refresh-opt-removed').selectOption('delete');
      await expect(opts).toContainText('cannot be restored');
      await expect(opts.getByTestId('wsdl-refresh-opt-keep-values')).toBeChecked();
      await expect(opts.getByTestId('wsdl-refresh-opt-backup')).toBeChecked();
      await expect(opts).toContainText('Save a copy of each request before overwriting it (as a saved response named “Before WSDL refresh”)'); // [UX-J7]
      const line = dlg.getByTestId('wsdl-refresh-summary-line');
      await expect(line).toContainText('2 updated');
      await expect(line).toContainText('1 created');
      await expect(line).toContainText('1 deleted');
      await expect(line).toContainText('1 saved response');
      // Create new for the edited one: the line follows.
      await editedRow.getByTestId('wsdl-refresh-decision-new').click();
      await expect(line).toContainText('1 updated');
      await expect(line).toContainText('2 created');
      await editedRow.getByTestId('wsdl-refresh-decision-overwrite').click();
      await dlg.getByTestId('wsdl-refresh-apply').click();
      await expect(dlg.getByTestId('wsdl-refresh-result')).toContainText('2 requests updated');
      await dlg.getByTestId('wsdl-refresh-done').click();
      await expect(dlg).toHaveCount(0);
      await expectToast(page, 'success', 'WSDL refreshed');
      await expect(page.getByTestId('node-Subscribe')).toBeVisible();
      await expect(page.getByTestId('node-GetLegacy')).toHaveCount(0);
    });

    test('UI: UX P2-9 / P2-10 / P2-11 a request not in the WSDL: a text badge, a "Port · Operation" tooltip, no sample response, Validate offers delete', async ({ page }) => {
      const { schemaId } = await seedUi(page, 'wsdl_refresh_gone_ui');
      const p = await (await page.request.post(`/api/schemas/${schemaId}/refresh/preview`, { data: files(refreshWsdl({ legacy: false })) })).json();
      expect((await page.request.post(`/api/schemas/${schemaId}/refresh/apply`, { data: { previewId: p.previewId, baseSha256: p.baseSha256, options: { removed: 'mark' } } })).ok()).toBeTruthy();
      const badge = treeNode(page, 'GetLegacy').getByTestId('request-not-in-wsdl');
      await expect(badge).toHaveText('Not in WSDL');
      await expect(badge).toHaveAttribute('title', 'Not in WSDL: the WSDL no longer has P · GetLegacy');
      // R5-NOT-IN-WSDL-BADGE: an icon-only marker (the name keeps its width)
      expect((await badge.boundingBox())!.width, 'the badge is icon-only').toBeLessThan(28);
      // The name keeps real room next to the badge (it used to shrink to one letter); the sidebar width itself may still ellipsize it.
      expect((await page.getByTestId('node-GetLegacy').boundingBox())!.width, 'the request name keeps its width').toBeGreaterThan(40);
      await page.getByTestId('node-GetLegacy').click();
      await expect(page.getByTestId('response-sample-btn'), 'no output to build a sample from').toHaveCount(0);
      await page.getByTestId('req-tab-body').click();
      await page.getByTestId('body-validate-btn').click();
      const panel = page.getByTestId('validation-panel');
      await expect(panel).toContainText('Not checked · operation not in WSDL', { timeout: 30_000 });
      await expect(panel).toContainText('P · GetLegacy');
      await expect(panel).toContainText('or delete it');
      await expect(panel).not.toContainText('Link the request to another operation');
    });

    test('UI: UX P2-14 step 1 uses the styled file picker; Check for changes waits for input', async ({ page }) => {
      await seedUi(page, 'wsdl_refresh_p214');
      await page.getByTestId('node-RefreshSvc').click({ button: 'right' });
      await page.getByTestId('context-menu-refresh-wsdl').click();
      const dlg = page.getByTestId('wsdl-refresh-dialog');
      const check = dlg.getByTestId('wsdl-refresh-check');
      await expect(dlg.getByTestId('wsdl-refresh-mode-file'), 'no source URL: file mode').toBeChecked();
      await expect(dlg.getByTestId('wsdl-refresh-file-btn')).toHaveText('Choose files');
      await expect(check).toBeDisabled();
      await dlg.getByTestId('wsdl-refresh-file').setInputFiles({ name: 'q.wsdl', mimeType: 'text/xml', buffer: Buffer.from(refreshWsdl(V2)) });
      await expect(dlg).toContainText('q.wsdl');
      await expect(check).toBeEnabled();
      await dlg.getByTestId('wsdl-refresh-mode-paste').check();
      await expect(check).toBeDisabled();
      await dlg.getByTestId('wsdl-refresh-paste').fill(refreshWsdl(V2));
      await expect(check).toBeEnabled();
      await dlg.getByTestId('wsdl-refresh-mode-url').check();
      await expect(check).toBeDisabled();
    });

    test('UI: UX P3 the result names the backup snapshot, the toast counts marked requests, my own refresh banner says "You"', async ({ page }) => {
      await seedUi(page, 'wsdl_refresh_p3');
      await page.getByTestId('node-GetQuote (2)').click();
      await page.getByTestId('request-url-input').click();
      await page.keyboard.press('End');
      await page.keyboard.type('?x=1');
      await page.getByTestId('node-RefreshSvc').click({ button: 'right' });
      await page.getByTestId('context-menu-refresh-wsdl').click();
      const dlg = page.getByTestId('wsdl-refresh-dialog');
      await dlg.getByTestId('wsdl-refresh-mode-paste').check();
      await dlg.getByTestId('wsdl-refresh-paste').fill(refreshWsdl(V2));
      await dlg.getByTestId('wsdl-refresh-check').click();
      await dlg.getByTestId('wsdl-refresh-opt-removed').selectOption('mark');
      await dlg.getByTestId('wsdl-refresh-apply').click();
      await expect(dlg.getByTestId('wsdl-refresh-result')).toContainText(/named “Before WSDL refresh · \d{4}-\d\d-\d\d \d\d:\d\d UTC”/);
      await dlg.getByTestId('wsdl-refresh-done').click();
      await expectToast(page, 'success', /2 updated, 1 created, 1 marked “Not in WSDL”/);
      await expect(page.getByTestId('request-refreshed-banner')).toContainText('You refreshed the WSDL');
    });

    test('UI: UX P3 the collection WSDL tab says what is stored (N operations · N files); its footer only closes', async ({ page }) => {
      await seedUi(page, 'wsdl_refresh_tab');
      await page.getByTestId('node-RefreshSvc').click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Settings…' }).click();
      await page.getByTestId('group-edit-wsdl-tab').click();
      const card = page.getByTestId('collection-wsdl-sources').getByTestId('wsdl-source-card');
      await expect(card.getByTestId('wsdl-source-counts')).toHaveText('3 operations · 1 file');
      await expect(page.getByTestId('group-edit-save-btn'), 'nothing to save on this tab: changes here apply at once').toHaveCount(0);
      await page.getByTestId('group-edit-close-btn').click();
      await expect(page.getByRole('dialog', { name: /^Settings: / })).toHaveCount(0);
    });

    test('UI: RF-8 a request edited by a teammate after the review stops Apply; nothing is changed', async ({ page }) => {
      const ids = await seedUi(page, 'wsdl_refresh_rf8_ui');
      await page.getByTestId('node-RefreshSvc').click({ button: 'right' });
      await page.getByTestId('context-menu-refresh-wsdl').click();
      const dlg = page.getByTestId('wsdl-refresh-dialog');
      await dlg.getByTestId('wsdl-refresh-mode-paste').check();
      await dlg.getByTestId('wsdl-refresh-paste').fill(refreshWsdl(V2));
      await dlg.getByTestId('wsdl-refresh-check').click();
      await expect(dlg.getByTestId('wsdl-refresh-filter-changed')).toContainText('1');
      expect((await page.request.put(`/api/requests/${ids.plain}`, { data: { description: 'teammate edit' } })).ok()).toBeTruthy();
      await dlg.getByTestId('wsdl-refresh-apply').click();
      await expect(dlg.getByTestId('wsdl-refresh-error')).toContainText('changed since this review');
      await expect(dlg.getByTestId('wsdl-refresh-error')).toContainText('Nothing was changed');
      await expect(dlg.getByTestId('wsdl-refresh-result')).toHaveCount(0);
    });

    test('UI: SOAP-REFRESH-DEFAULT no removed operations: no choice about them', async ({ page }) => {
      await seedUi(page, 'wsdl_refresh_none_removed');
      await page.getByTestId('node-RefreshSvc').click({ button: 'right' });
      await page.getByTestId('context-menu-refresh-wsdl').click();
      const dlg = page.getByTestId('wsdl-refresh-dialog');
      await dlg.getByTestId('wsdl-refresh-mode-paste').check();
      await dlg.getByTestId('wsdl-refresh-paste').fill(refreshWsdl({ ...V2, legacy: true }));
      await dlg.getByTestId('wsdl-refresh-check').click();
      await expect(dlg.getByTestId('wsdl-refresh-filter-removed')).toContainText('0');
      await expect(dlg.getByTestId('wsdl-refresh-options')).toBeVisible();
      await expect(dlg.getByTestId('wsdl-refresh-opt-removed')).toHaveCount(0);
      await expect(dlg.getByTestId('wsdl-refresh-options')).not.toContainText('removed operations');
    });

    test('UI: paste a WSDL from the WSDL tab of the collection; errors change nothing, the same WSDL is up to date; the Body link refreshes too @electron', async ({ page }) => {
      const ids = await seedUi(page, 'wsdl_refresh_paste');
      await page.getByTestId('node-RefreshSvc').click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Settings…' }).click();
      await page.getByTestId('group-edit-wsdl-tab').click();
      const card = page.getByTestId('collection-wsdl-sources').getByTestId('wsdl-source-card');
      await expect(card).toHaveCount(1);
      await expect(card.getByTestId('wsdl-source-url')).toContainText('no URL');
      // EXPLORE-R3-WSDL-4: the import is the first refresh, so the card never says Never after an import.
      await expect(card.getByTestId('wsdl-source-refreshed')).not.toContainText('Never');
      await card.getByTestId('wsdl-source-refresh').click();
      const dlg = page.getByTestId('wsdl-refresh-dialog');
      await dlg.getByTestId('wsdl-refresh-mode-paste').check();
      await dlg.getByTestId('wsdl-refresh-paste').fill('<wsdl:definitions');
      await dlg.getByTestId('wsdl-refresh-check').click();
      await expect(dlg.getByTestId('wsdl-refresh-error')).toContainText('Nothing was changed');
      await dlg.getByTestId('wsdl-refresh-paste').fill(refreshWsdl());
      await dlg.getByTestId('wsdl-refresh-check').click();
      await expect(dlg.getByTestId('wsdl-refresh-up-to-date')).toBeVisible();
      await dlg.getByRole('button', { name: 'Close', exact: true }).last().click();
      await expect(dlg).toHaveCount(0);
      await expect(card.getByTestId('wsdl-source-refreshed')).not.toContainText('Never');
      await page.getByRole('dialog', { name: /^Settings: / }).getByRole('button', { name: 'Close' }).click();

      // From the Body tab of the edited request.
      await page.getByTestId('node-GetQuote (2)').click();
      await page.getByTestId('req-tab-body').click();
      await page.getByTestId('body-schema-link').click();
      await expect(page.getByTestId('body-schema-open-source')).toBeVisible();
      await page.getByTestId('body-schema-refresh').click();
      await dlg.getByTestId('wsdl-refresh-mode-paste').check();
      await dlg.getByTestId('wsdl-refresh-paste').fill(refreshWsdl(V2));
      await dlg.getByTestId('wsdl-refresh-check').click();
      await expect(dlg.locator(`[data-testid="wsdl-refresh-request"][data-request-id="${ids.edited}"]`).getByTestId('wsdl-refresh-decision')).toBeVisible();
      await dlg.getByTestId('wsdl-refresh-opt-removed').selectOption('mark');
      await expect(dlg.getByTestId('wsdl-refresh-summary-line')).toContainText('1 marked');
      await dlg.getByTestId('wsdl-refresh-apply').click();
      await dlg.getByTestId('wsdl-refresh-done').click();
      // The open tab shows the overwritten body (values kept); the kept GetLegacy request is marked.
      await expect(page.locator('.monaco-editor').first()).toContainText('currency');
      await expect(page.locator('.monaco-editor').first()).toContainText('MSFT');
      await expect(treeNode(page, 'GetLegacy').getByTestId('request-not-in-wsdl')).toBeVisible();
      await page.getByTestId('node-GetLegacy').click();
      await page.getByTestId('req-tab-body').click();
      await expect(page.getByTestId('body-schema-not-in-wsdl')).toBeVisible();
      await page.getByTestId('body-validate-btn').click();
      await expect(page.getByTestId('body-validation-chip')).toHaveText('Not checked · not in WSDL');
      await expect(page.getByText('Not checked · operation not in WSDL')).toBeVisible();
    });
  });

  test.describe('SEC10 - WSDL import does not follow external imports', () => {
    test('an xsd:import pointing at an http URL is refused and the URL is never requested', async () => {
      const hitServer = await startHitServer();
      try {
        const u = await newUser('sec10_http_import');
        const before = await collectionCount(u.ctx, u.wsId);
        const res = await u.ctx.post('/api/import/wsdl', {
          data: { wsdl: wsdl(`<xsd:import namespace="urn:other" schemaLocation="${hitServer.url}"/>`), workspaceId: u.wsId },
        });
        expect(res.status(), 'external import must be rejected').toBe(400);
        expect(hitServer.hits(), 'server must not fetch the imported URL').toBe(0);
        expect(await collectionCount(u.ctx, u.wsId)).toBe(before);
        await u.ctx.dispose();
      } finally {
        await hitServer.close();
      }
    });

    test('an xsd:include inside <types> pointing at an http URL is refused and never fetched', async () => {
      const hitServer = await startHitServer();
      try {
        const u = await newUser('sec10_http_include');
        const res = await u.ctx.post('/api/import/wsdl', {
          data: { wsdl: wsdl(`<xsd:include schemaLocation="${hitServer.url}"/>`), workspaceId: u.wsId },
        });
        expect(res.status(), 'external include must be rejected').toBe(400);
        expect(hitServer.hits(), 'server must not fetch the included URL').toBe(0);
        await u.ctx.dispose();
      } finally {
        await hitServer.close();
      }
    });

    test('an import of a local file is refused and no collection is created', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec10-local-'));
      try {
        const localXsd = path.join(dir, 'other.xsd');
        fs.writeFileSync(localXsd, OTHER_XSD);
        const u = await newUser('sec10_local');
        const before = await collectionCount(u.ctx, u.wsId);
        const res = await u.ctx.post('/api/import/wsdl', {
          data: { wsdl: wsdl(`<xsd:include schemaLocation="${localXsd}"/>`), workspaceId: u.wsId },
        });
        expect(res.status(), 'local file import must be rejected').toBe(400);
        expect(await collectionCount(u.ctx, u.wsId)).toBe(before);
        await u.ctx.dispose();
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test('a self-contained WSDL still imports into a collection with its operation', async () => {
      const u = await newUser('sec10_legit');
      const res = await u.ctx.post('/api/import/wsdl', { data: { wsdl: wsdl(''), workspaceId: u.wsId } });
      expect(res.status(), 'self-contained WSDL must import').toBe(200);
      const { collectionId } = await res.json();
      expect(collectionId).toBeTruthy();
      const folders = await u.ctx.get(`/api/collections/${collectionId}/folders`);
      expect(folders.status()).toBe(200);
      expect(JSON.stringify(await folders.json())).toContain('PingService');
      await u.ctx.dispose();
    });
  });
}

// ── SEC11 (moved from sec-sec11.spec.ts) ──
{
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
      const reg = await registerApi(ctx, { name: 'SEC11 User', email, password: 'password123' });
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
}

test('bulk edit "Reset all" headers keeps the SOAP headers of WSDL requests', async ({ page }) => {
  await registerUser(page, 'soapreset');
  const wss = await (await page.request.get('/api/workspaces')).json();
  const wsId = (wss.find((w: any) => w.isPersonal) ?? wss[0])._id;
  const wsdl = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:r" targetNamespace="urn:r" name="ResetSvc">
    <wsdl:types><xs:schema targetNamespace="urn:r"><xs:element name="Ping" type="xs:string"/></xs:schema></wsdl:types>
    <wsdl:message name="In"><wsdl:part name="p" element="q:Ping"/></wsdl:message>
    <wsdl:portType name="PT"><wsdl:operation name="Ping"><wsdl:input message="q:In"/></wsdl:operation></wsdl:portType>
    <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="Ping"><soap:operation soapAction="urn:Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
    <wsdl:service name="S"><wsdl:port name="P" binding="q:B"><soap:address location="http://r.test/s"/></wsdl:port></wsdl:service></wsdl:definitions>`;
  const imp = await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files: [{ id: 'f0', name: 'r.wsdl', content: wsdl }] } });
  expect(imp.ok(), await imp.text()).toBeTruthy();
  const { collectionId } = await imp.json();
  const [request] = await (await page.request.get(`/api/collections/${collectionId}/requests`)).json();
  const soapKeys = request.headers.map((h: any) => h.key);
  expect(soapKeys.length).toBeGreaterThan(0);
  await page.request.put(`/api/requests/${request._id}`, { data: { headers: [...request.headers, { key: 'X-Extra', value: '1', enabled: true }] } });

  await page.reload();
  await page.getByTestId('node-ResetSvc').click({ button: 'right' });
  await page.getByTestId('context-menu-find-replace').click();
  const dialog = page.getByTestId('find-replace-dialog');
  await dialog.getByTestId('fr-tab-bulk').click();
  await dialog.getByTestId('bulk-pick-headers').click();
  await dialog.getByRole('button', { name: 'Reset all' }).click();
  await expect(dialog.getByLabel('Also remove SOAP headers (Content-Type, SOAPAction)')).not.toBeChecked();
  await dialog.getByTestId('fr-apply').click();
  await page.getByTestId('fr-confirm').getByTestId('confirm-btn').click();
  await expect.poll(async () => (await (await page.request.get(`/api/requests/${request._id}`)).json()).headers.map((h: any) => h.key)).toEqual(soapKeys);
});

/** FILE-VARS phase 6: an environment travels with its files (export with Include files, import with the quota checked first). */
test.describe('[FILE-VARS] environment export and import with files', () => {
  const sha = (d: Buffer) => createHash('sha256').update(d).digest('hex');
  const xml = Buffer.from('<doc>contract</doc>');
  const fileRow = (key: string, d: Buffer, name: string, sha256 = sha(d)) => ({ key, value: '', type: 'file', enabled: true, file: { name, size: d.length, contentType: 'application/xml', mode: 'asis', sha256 } });
  const embedded = (...files: Buffer[]) => Object.fromEntries(files.map((d) => [sha(d), { contentType: 'application/xml', data: d.toString('base64') }]));
  const importEnv = (page: Page, doc: unknown) => page.getByTestId('env-import-input').setInputFiles({ name: 'staging.reqspace_environment.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)) });
  const openEnvs = async (page: Page) => { await page.getByTestId('tab-environments').click(); await expect(page.getByTestId('env-import')).toHaveAttribute('title', 'Import environment'); };

  test('[FILE-VARS] import: files are uploaded, a too-big or unreadable one comes in without its file and is listed; the same name becomes "staging (2)"', async ({ page }) => {
    const { wsId } = await scene(page);
    await openEnvs(page);
    const big = Buffer.alloc(6 * 1024 * 1024 + 10, 1);
    const doc = {
      name: 'staging', _postman_variable_scope: 'environment', _reqSpace_variable_scope: 'environment',
      values: [
        { key: 'host', value: 'h1', type: 'default', enabled: true },
        fileRow('contract', xml, 'contract.xml'),
        fileRow('huge', big, 'huge.bin'),
        fileRow('broken', xml, 'broken.xml', 'a'.repeat(64)),
      ],
      _reqSpace_files: { ...embedded(xml, big), ['a'.repeat(64)]: { contentType: 'text/plain', data: '!!!' } },
    };
    await importEnv(page, doc);
    const dialog = page.getByTestId('import-dialog');
    await expect(dialog).toContainText('Imported “staging”', { timeout: 30_000 });
    await expect(page.getByTestId('import-summary')).toHaveText('4 variables, 1 file (19 B).');
    await expect(page.getByTestId('import-notes')).toContainText('{{huge}}: the file is 6.0 MB. A file variable can be up to 6 MB. Imported without its file.');
    await expect(page.getByTestId('import-notes')).toContainText('{{broken}}: the file in the export cannot be read. Imported without its file.');
    const envs = await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json();
    expect(envs.map((e: any) => e.name)).toEqual(['staging']);
    expect(envs[0].variables.map((v: any) => [v.key, v.file?.sha256 ?? null])).toEqual([['host', null], ['contract', sha(xml)], ['huge', null], ['broken', null]]);
    expect((await page.request.get(`/api/workspaces/${wsId}/files/${sha(xml)}`)).ok()).toBeTruthy();
    await page.getByTestId('import-open').click();
    await expect(page.getByTestId('env-var-error').first()).toHaveText('The file was not imported. Choose it again.');
    await expect(page.getByTestId('env-var-error')).toHaveCount(2);

    await importEnv(page, doc);
    await expect(dialog).toContainText('Imported “staging (2)”', { timeout: 30_000 });
    await expect(page.getByTestId('import-open')).toHaveText('Open “staging (2)”');
    await page.getByTestId('import-close').click();
    await expect(page.getByTestId('env-node-staging (2)')).toBeVisible();
  });

  test('[FILE-VARS] import: the quota is checked first; nothing is created, and "Import without files" brings the names only', async ({ page }) => {
    const { wsId } = await scene(page);
    await openEnvs(page);
    // The workspace is 5 bytes short of full.
    await page.route('**/api/workspaces/*/files', async (route) => {
      const res = await route.fetch({ headers: { ...route.request().headers(), origin: new URL(page.url()).origin } });
      const limits = await res.json();
      await route.fulfill({ response: res, json: { ...limits, usedBytes: limits.quotaBytes - 5 } });
    });
    await importEnv(page, { name: 'q', values: [fileRow('contract', xml, 'contract.xml')], _reqSpace_files: embedded(xml) });
    const dialog = page.getByTestId('import-dialog');
    await expect(dialog).toContainText('Not imported');
    await expect(page.getByTestId('import-quota')).toContainText('The files need 19 B, but the workspace has 5 B free');
    await expect(page.getByTestId('import-quota')).toContainText('Nothing was created.');
    await expect(dialog).toContainText('Or import without the files: the file variables come in without their files.');
    expect(await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json()).toHaveLength(0);
    await page.getByTestId('import-without-files').click();
    await expect(page.getByTestId('import-summary')).toHaveText('1 variable, 0 files (0 B).');
    const [env] = await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json();
    expect(env.variables[0]).toMatchObject({ key: 'contract', type: 'file', file: { name: 'contract.xml', mode: 'asis' } });
    expect(env.variables[0].file.sha256).toBeUndefined();
  });

  test('[FILE-VARS] export: Include files writes the bytes into the JSON; a Globals export merges back into Globals', async ({ page }) => {
    const { wsId } = await scene(page);
    await fileVar(page, wsId, 'logo', xml, { name: 'logo.xml', contentType: 'application/xml', mode: 'asis' });
    await page.reload();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('env-globals-btn').click();
    await page.getByTestId('env-export-btn').click();
    const dialog = page.getByTestId('export-dialog');
    await expect(dialog).toContainText('Include files (1 file, 19 B)');
    await expect(dialog).toContainText('Files are written into the JSON as base64. Without them, file variables are exported by name only.');
    await expect(page.getByTestId('export-include-files')).toBeChecked();
    let dl = page.waitForEvent('download');
    await page.getByTestId('export-go').click();
    const withFiles = JSON.parse(fs.readFileSync((await (await dl).path())!, 'utf8'));
    await expect(page.getByTestId('toast-success').filter({ hasText: 'The environment was downloaded as JSON.' })).toBeVisible();
    expect(withFiles._reqSpace_variable_scope).toBe('globals');
    expect(withFiles._reqSpace_files).toEqual(embedded(xml));
    expect(withFiles.values[0]).toEqual({ key: 'logo', value: '', type: 'file', enabled: true, file: { name: 'logo.xml', size: 19, contentType: 'application/xml', mode: 'asis', sha256: sha(xml) } });

    await page.getByTestId('env-export-btn').click();
    await page.getByTestId('export-include-files').uncheck();
    dl = page.waitForEvent('download');
    await page.getByTestId('export-go').click();
    const namesOnly = JSON.parse(fs.readFileSync((await (await dl).path())!, 'utf8'));
    await expect(page.getByTestId('toast-success').filter({ hasText: 'File variables were exported by name only.' })).toBeVisible();
    expect(namesOnly._reqSpace_files).toBeUndefined();
    expect(namesOnly.values[0].file.sha256).toBeUndefined();

    // Back into Globals: the same name is replaced, the rest stay.
    expect((await page.request.put(`/api/workspaces/${wsId}/global-environment`, { data: { variables: [{ key: 'keep', initialValue: '1', currentValue: '1', enabled: true }, { key: 'logo', initialValue: 'text', currentValue: 'text', enabled: true }] } })).ok()).toBeTruthy();
    await page.reload();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    await page.getByTestId('tab-environments').click();
    await importEnv(page, withFiles);
    await expect(page.getByTestId('import-dialog')).toContainText('Imported Global', { timeout: 30_000 });
    await expect(page.getByTestId('import-summary')).toHaveText('1 variable, 1 file (19 B). Variables with the same name were replaced.');
    const globals = await (await page.request.get(`/api/workspaces/${wsId}/global-environment`)).json();
    expect(globals.variables.map((v: any) => [v.key, v.type === 'file' ? 'file' : 'text', v.file?.sha256 ?? null])).toEqual([['keep', 'text', null], ['logo', 'file', sha(xml)]]);
  });

  test('[EXPLORE-R3-PMGLOBALS] a Postman globals file merges into Globals, not into a new environment', async ({ page }) => {
    const { wsId } = await scene(page);
    expect((await page.request.put(`/api/workspaces/${wsId}/global-environment`, { data: { variables: [{ key: 'keep', initialValue: '1', currentValue: '1', enabled: true }, { key: 'org', initialValue: 'old', currentValue: 'old', enabled: true }] } })).ok()).toBeTruthy();
    await page.reload();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    await openEnvs(page);
    await importEnv(page, { name: 'My Workspace Globals', _postman_variable_scope: 'globals', values: [{ key: 'org', value: 'acme', enabled: true }, { key: 'region', value: 'eu', enabled: true }] });
    await expect(page.getByTestId('import-dialog')).toContainText('Imported Postman globals');
    expect(await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json()).toHaveLength(0);
    const globals = await (await page.request.get(`/api/workspaces/${wsId}/global-environment`)).json();
    expect(globals.variables.map((v: any) => [v.key, v.initialValue])).toEqual([['keep', '1'], ['org', 'acme'], ['region', 'eu']]);
  });

  test('[EXPLORE-R3-PMGLOBALS] the main Import dialog names a Postman globals file and merges it into Globals', async ({ page }) => {
    const { wsId } = await scene(page);
    await page.getByTestId('import-btn').click();
    await page.getByTestId('import-file-input').setInputFiles({ name: 'globals.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ name: 'G', _postman_variable_scope: 'globals', values: [{ key: 'org', value: 'acme', enabled: true }] })) });
    await expect(page.getByTestId('import-detected-format')).toHaveText('Postman globals');
    await page.getByTestId('import-submit').click();
    await expect.poll(async () => ((await (await page.request.get(`/api/workspaces/${wsId}/global-environment`)).json()).variables ?? []).map((v: any) => v.key)).toContain('org');
    expect(await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json()).toHaveLength(0);
  });

  test('[FILE-VARS] a workspace export carries the files of file variables and the Globals', async ({ page }) => {
    const { wsId } = await scene(page);
    await fileVar(page, wsId, 'logo', xml, { name: 'logo.xml', contentType: 'application/xml', mode: 'asis' });
    const admin = await apiAsAdmin();
    try {
      const dump = await (await admin.get(`/api/admin/export/${wsId}`)).json();
      expect(Object.keys(dump.files)).toEqual([sha(xml)]);
      expect(JSON.parse(dump.globals[0].variables)[0]).toMatchObject({ key: 'logo', type: 'file', file: { sha256: sha(xml) } });
    } finally { await admin.dispose(); }
  });
});

// UX-J4: one bad file does not stop the others, and pressing Import again sends only the bad one.
test('[UX-J4] each file of a multi-file import has its own status', async ({ page }) => {
  await registerUser(page, 'multiimport');
  const col = (name: string) => ({ name: `${name}.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ info: { name, schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [] })) });
  await page.getByTestId('import-btn').click();
  await page.getByTestId('import-file-input').setInputFiles([col('First'), { name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{"nothing":true}') }, col('Last')]);
  await page.getByTestId('import-submit').click();
  await expect(page.getByTestId('import-status-0')).toHaveText('Imported');
  await expect(page.getByTestId('import-status-1')).toHaveText('Not imported');
  await expect(page.getByTestId('import-status-2')).toHaveText('Imported');
  await expect(page.getByTestId('import-summary')).toContainText('2 of 3 files imported.');
  await expect(page.getByTestId('import-submit')).toHaveText('Try again');
});
