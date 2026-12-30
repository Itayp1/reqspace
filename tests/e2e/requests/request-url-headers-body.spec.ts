import { test, expect, API_URL, registerApi } from '../fixtures';
import { type Page, request as pwRequest, type APIRequestContext } from '@playwright/test';
import http from 'http';
import { type AddressInfo } from 'net';
import { registerUser, expandNode } from '../helpers';
import { mockServer, scene, envVar, fileVar } from '../scene';

test.describe('URL, headers and body of a sent request', () => {
  interface Seen { method: string; url: string; headers: Record<string, string | string[] | undefined>; body: string }
  let server: http.Server;
  let PORT = 0;
  let seen: Seen[] = [];
  const base = () => `http://localhost:${PORT}`;
  const hitsOn = (prefix: string) => seen.filter((s) => s.url.startsWith(prefix));

  test.beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const cors: Record<string, string> = {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': '*',
          'Access-Control-Allow-Headers': String(req.headers['access-control-request-headers'] || '*'),
        };
        if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
        const rec: Seen = { method: req.method || '', url: req.url || '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
        seen.push(rec);
        const m = /^\/status\/(\d+)/.exec(rec.url);
        res.writeHead(m ? Number(m[1]) : 200, { ...cors, 'Content-Type': 'application/json' });
        res.end(JSON.stringify(rec));
      });
    });
    await new Promise<void>((r) => server.listen(0, r));
    PORT = (server.address() as AddressInfo).port;
  });
  test.afterAll(async () => { await new Promise((r) => server.close(r)); });
  test.beforeEach(() => { seen = []; });

  /** Fresh account, landed on a new empty request tab. */
  async function newRequestPage(page: Page, prefix = 'dfail') {
    const email = await registerUser(page, prefix);
    // Sending jar cookies is off by default; the cookie tests below need it on.
    await page.request.put('/api/auth/settings', { data: { sendCookies: true } });
    await page.reload();
    await page.getByTestId('create-request-btn').click();
    await expect(page.getByTestId('request-url-input')).toBeVisible();
    return email;
  }

  async function send(page: Page) {
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toBeVisible({ timeout: 15000 });
  }

  async function setUrl(page: Page, url: string) {
    await page.getByTestId('request-url-input').fill(url);
  }

  async function addHeader(page: Page, idx: number, key: string, value: string) {
    await page.getByTestId('req-tab-headers').click();
    await page.getByTestId(`kv-key-${idx}`).fill(key);
    await page.getByTestId(`kv-val-${idx}`).fill(value);
  }

  async function openConsole(page: Page) {
    if (!(await page.getByTestId('console-drawer').isVisible().catch(() => false))) {
      await page.getByTestId('console-toggle-btn').click();
    }
    await expect(page.getByTestId('console-drawer')).toBeVisible();
  }

  /** Text of the newest request log's expanded details in the Console (secrets revealed). */
  async function consoleRequestDetails(page: Page): Promise<string> {
    await openConsole(page);
    const reveal = page.getByTestId('console-reveal-btn');
    await page.getByTestId('console-log-request').first().click();
    let text = await page.getByTestId('console-log-details').first().innerText();
    if (text.includes('••••') && (await reveal.isVisible().catch(() => false))) {
      await reveal.click();
      text = await page.getByTestId('console-log-details').first().innerText();
    }
    return text;
  }

  async function personalWorkspaceId(page: Page): Promise<string> {
    const wss = await (await page.request.get('/api/workspaces')).json();
    const list = Array.isArray(wss) ? wss : wss.workspaces;
    const ws = list.find((w: any) => w.isPersonal) ?? list[0];
    return ws.id ?? ws._id;
  }

  /** After a reload: make sure an empty request tab is open. */
  async function ensureRequestTab(page: Page) {
    const url = page.getByTestId('request-url-input');
    await page.waitForTimeout(1500);
    if (!(await url.isVisible().catch(() => false))) {
      const cr = page.getByTestId('create-request-btn');
      if (await cr.isVisible().catch(() => false)) await cr.click();
      else await page.getByTestId('new-tab-btn').click();
    }
    await expect(url).toBeVisible();
  }

  test('bulk edit from the editor: the section link, reset headers keeps Authorization, the open URL follows', async ({ page }) => {
    await registerUser(page, 'bulklink');
    const wsId = await personalWorkspaceId(page);
    const col = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'LinkCol' } })).json();
    const folder = await (await page.request.post(`/api/collections/${col._id}/folders`, { data: { name: 'LinkFolder' } })).json();
    const created = await page.request.post(`/api/collections/${col._id}/requests`, { data: {
      name: 'LinkReq', method: 'GET', url: `${base()}/bulk`, folderId: folder._id,
      headers: [{ key: 'X-Saved', value: '1', enabled: true }], auth: { type: 'bearer', bearer: { token: 'tkn' } },
    } });
    expect(created.ok(), await created.text()).toBeTruthy();
    await page.reload();
    await page.getByTestId('node-LinkCol').click();
    await page.getByTestId('node-LinkFolder').click();
    await page.getByTestId('node-LinkReq').click();
    const dialog = page.getByTestId('find-replace-dialog');
    const apply = async () => {
      await dialog.getByTestId('fr-apply').click();
      await page.getByTestId('fr-confirm').getByTestId('confirm-btn').click();
      await expect(page.getByTestId('fr-confirm')).toHaveCount(0);
      await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    };

    await page.getByTestId('req-tab-headers').click();
    await expect(page.getByTestId('bulk-edit-link')).toHaveText('Find and replace headers in LinkFolder…');
    await page.getByTestId('bulk-edit-link').click();
    // F-m: the dialog is called what the link that opened it says.
    await expect(dialog).toContainText('Find and replace in LinkCol');
    await dialog.getByRole('button', { name: 'Reset all' }).click();
    await apply();
    await expect(page.getByTestId('kv-key-0')).toHaveValue('');
    await send(page);
    const hit = hitsOn('/bulk').at(-1)!;
    expect(hit.headers.authorization).toBe('Bearer tkn');
    expect(hit.headers['x-saved']).toBeUndefined();

    await page.getByTestId('req-tab-params').click();
    await page.getByTestId('bulk-edit-link').click();
    await dialog.getByLabel('Param name').fill('limit');
    await dialog.getByLabel('Value', { exact: true }).fill('7');
    await apply();
    // FR-DISCARD: nothing is saved before Apply, so closing does not ask.
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('request-url-input')).toHaveValue(`${base()}/bulk?limit=7`);
    await expect(page.getByTestId('kv-key-0')).toHaveValue('limit');
  });

  test('[UX-G1] Bulk edit keeps descriptions, and is off while there are File rows', async ({ page }) => {
    await registerUser(page, 'bulkdesc');
    await page.getByTestId('create-request-btn').click();
    await page.getByTestId('req-tab-headers').click();
    await page.getByTestId('kv-key-0').fill('X-One');
    await page.getByLabel('Description, row 1').fill('the first one');
    await page.getByRole('button', { name: 'Bulk edit', exact: true }).click();
    const bulk = page.getByLabel('Bulk edit, one key:value per line');
    await bulk.fill('X-On:1'); // a half-typed key, then the full one again
    await bulk.fill('X-One:1');
    await page.getByRole('button', { name: 'Key-value edit' }).click();
    await expect(page.getByLabel('Description, row 1')).toHaveValue('the first one');

    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-form-data').check();
    await page.getByLabel('Type, row 1').selectOption('file');
    await expect(page.getByRole('button', { name: 'Bulk edit', exact: true })).toBeDisabled();
    await expect(page.getByTestId('bulk-edit-blocked')).toBeVisible();
  });

  test('[D1.3] a #fragment is not leaked into the last query-param value', async ({ page }) => {
    await newRequestPage(page);
    await setUrl(page, `${base()}/echo?flag&empty=&eq=x=y#section`);
    await expect(page.getByTestId('kv-key-2')).toHaveValue('eq');
    await expect(page.getByTestId('kv-val-2')).toHaveValue('x=y');
  });

  test('[QUERY-VAR] a {{var}} typed in the Params tab stays readable in the URL and is substituted on send', async ({ page }) => {
    await scene(page, { url: `${base()}/q` }, [envVar('term', 'hello'), envVar('name', 'q')]);
    await page.getByTestId('req-tab-params').click();
    await page.getByTestId('kv-key-0').fill('{{name}}');
    await page.getByTestId('kv-val-0').fill('a&b {{term}}');
    await expect(page.getByTestId('request-url-input')).toHaveValue(`${base()}/q?{{name}}=a%26b%20{{term}}`);
    await send(page);
    expect(hitsOn('/q')[0].url).toBe('/q?q=a%26b%20hello');
  });

  test('[ADDR-DYN-STABLE] the address message with {{$guid}} is made once on Send and does not change every moment', async ({ page }) => {
    await newRequestPage(page);
    await setUrl(page, '?a=b{{$guid}}=');
    await page.getByTestId('request-send-btn').click();
    const text = page.getByTestId('url-warning-text');
    await expect(text).toBeVisible();
    const first = await text.textContent();
    await page.waitForTimeout(1500);
    expect(await text.textContent()).toBe(first);
  });

  test('[D1.5] URL without scheme gets http://; javascript: gets a clear "unsupported protocol" error', async ({ page }) => {
    await newRequestPage(page);
    await setUrl(page, `localhost:${PORT}/noscheme`);
    await send(page);
    await expect(page.getByTestId('response-status')).toContainText('200');
    expect(hitsOn('/noscheme').length).toBe(1);

    await setUrl(page, 'javascript:alert(1)');
    await send(page);
    const body = page.getByTestId('response-body-viewer');
    await expect(body).toContainText(/unsupported.protocol/i, { timeout: 20000 });
    await expect(body).not.toContainText('http://javascript');
  });

  test('[D1.6] an empty URL shows a client-side validation message, not a "500 Error" status', async ({ page }) => {
    await newRequestPage(page);
    await setUrl(page, '');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toBeVisible();
    await expect(page.getByTestId('response-body-viewer')).toContainText('Enter a request URL');
    await expect(page.getByTestId('response-status')).not.toContainText('500');
  });

  test('[D1.10] user:pass@host in the URL is sent as a Basic authorization header', async ({ page }) => {
    await newRequestPage(page);
    await setUrl(page, `http://admin:secret@localhost:${PORT}/basicauth`);
    await send(page);
    await expect(page.getByTestId('response-status')).toContainText('200');
    const hit = hitsOn('/basicauth')[0];
    expect(hit?.headers.authorization).toBe(`Basic ${Buffer.from('admin:secret').toString('base64')}`);
  });

  test('[D2.3] duplicate header names are all sent (folded per RFC 7230), not only the last', async ({ page }) => {
    await newRequestPage(page);
    await setUrl(page, `${base()}/dup`);
    await addHeader(page, 0, 'X-Dup', 'value1');
    await addHeader(page, 1, 'x-dup', 'value2');
    await send(page);
    const v = String(hitsOn('/dup')[0]?.headers['x-dup']);
    expect(v).toContain('value1');
    expect(v).toContain('value2');
  });

  test('[D2.5] a forbidden browser header (Host) triggers a visible warning instead of being dropped silently', async ({ page }) => {
    await newRequestPage(page);
    await setUrl(page, `${base()}/forbidden`);
    await addHeader(page, 0, 'Host', 'custom-host.example.com');
    await send(page);
    await openConsole(page);
    await expect(page.getByTestId('console-log-warn').filter({ hasText: /Host/ }).first()).toBeVisible();
  });

  test('[D2.6] a header value with Hebrew/Unicode does not crash the send', async ({ page }) => {
    await newRequestPage(page);
    await setUrl(page, `${base()}/unicode`);
    await addHeader(page, 0, 'X-Lang', 'עברית');
    await send(page);
    await expect(page.getByTestId('response-status')).toContainText('200');
    expect(hitsOn('/unicode')[0]?.headers['x-lang']).toBeTruthy();
  });

  test('[D2.8] the Console shows the auto Content-Length of a sent body', async ({ page }) => {
    await newRequestPage(page);
    await page.getByTestId('method-select').selectOption('POST');
    await setUrl(page, `${base()}/clen`);
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-raw').click();
    await page.locator('.monaco-editor').first().waitFor({ state: 'visible', timeout: 60000 });
    await page.getByTestId('monaco-editor-container').click();
    await page.keyboard.type('{"a":1}');
    await send(page);
    const details = await consoleRequestDetails(page);
    expect(details.toLowerCase()).toContain('content-length');
  });

  test('[D3.1] JSON comments in a raw body are stripped before sending (default language)', async ({ page }) => {
    await newRequestPage(page);
    await page.getByTestId('method-select').selectOption('POST');
    await setUrl(page, `${base()}/jsoncomments`);
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-raw').click();
    await page.locator('.monaco-editor').first().waitFor({ state: 'visible', timeout: 60000 });
    await page.getByTestId('monaco-editor-container').click();
    await page.keyboard.type('{');
    await page.keyboard.press('Enter');
    await page.keyboard.type('// note');
    await page.keyboard.press('Enter');
    await page.keyboard.type('"name":"test"');
    await send(page);
    const body = hitsOn('/jsoncomments')[0]?.body ?? '';
    expect(body).not.toContain('note');
    expect(JSON.parse(body)).toEqual({ name: 'test' });
  });

  /** A saved POST request in collection FormCol, form-data selected, row 0 = a File row "doc". */
  async function fileRow(page: Page, path: string) {
    await newRequestPage(page);
    const id = await personalWorkspaceId(page);
    const col = await page.request.post(`/api/workspaces/${id}/collections`, { data: { name: 'FormCol' } });
    expect(col.ok()).toBeTruthy();
    await page.reload();
    await ensureRequestTab(page);
    await page.getByTestId('method-select').selectOption('POST');
    await setUrl(page, `${base()}${path}`);
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-form-data').click();
    await page.getByTestId('kv-key-0').fill('doc');
    await page.getByLabel('Type, row 1').selectOption('file');
    return id;
  }
  async function saveAndReopen(page: Page, name: string) {
    await page.getByTestId('request-save-btn').click();
    await page.getByTestId('save-req-name-input').fill(name);
    await page.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: 'FormCol', exact: true }).click(); // nothing is preselected (EXPLORE-R3-SAVEPICK)
    await page.getByTestId('save-req-submit-btn').click();
    await expect(page.getByTestId('save-req-name-input')).toBeHidden();
    await page.reload();
    await expandNode(page, 'FormCol');
    await page.getByTestId(`node-${name}`).click();
    await page.getByTestId('req-tab-body').click();
  }

  test('[UX-G16] on a phone a parameter keeps its description, under the value', async ({ page }) => {
    await newRequestPage(page, 'g16');
    await page.getByTestId('kv-key-0').fill('q');
    await page.getByLabel('Description, row 1').fill('the search text');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByLabel('Description, row 1')).toBeVisible();
    const [value, desc] = await Promise.all([page.getByTestId('kv-val-0').boundingBox(), page.getByLabel('Description, row 1').boundingBox()]);
    expect(desc!.y).toBeGreaterThan(value!.y);
    await page.mouse.move(0, 0);
    await expect(page.getByRole('button', { name: 'Delete q' })).toHaveCSS('opacity', '1'); // [F-cc] no hover needed
    await expect(page.getByRole('img', { name: 'Unsaved' }).first()).toBeVisible();
  });

  test('[D3.4][FILE-ATTACH] a small form-data file is saved with the request: after reload it is sent and downloadable', async ({ page }) => {
    await fileRow(page, '/formfile');
    await page.locator('input[type=file]').first().setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('hello-saved-file') });
    await expect(page.getByTestId('kv-file-state-0')).toHaveText('Saved with the request');
    await expect(page.getByTestId('body-files-footer')).toContainText('This request keeps 1 of 5 files, up to 1 MB each. A bigger file is sent from this window only, or save it as a file variable (up to 6 MB).');
    await saveAndReopen(page, 'FormFileReq');
    await expect(page.getByTestId('kv-file-state-0')).toHaveText('Saved with the request');
    await send(page);
    await expect(page.getByTestId('response-status')).toContainText('200');
    const sent = hitsOn('/formfile').at(-1)?.body ?? '';
    expect(sent).toContain('filename="a.txt"');
    expect(sent).toContain('hello-saved-file');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download', exact: true }).click();
    expect((await download).suggestedFilename()).toBe('a.txt');
  });

  test('[FILE-ATTACH][FILE-VARS] a file over 1 MB becomes a temporary file of this window: sent, never saved; after reload it is not set and Send is blocked', async ({ page }) => {
    await fileRow(page, '/formbig');
    await page.getByTestId('kv-file-0').setInputFiles({ name: 'big.txt', mimeType: 'text/plain', buffer: Buffer.alloc(1024 * 1024 + 5, 'b') });
    await expect(page.getByTestId('file-var-chip')).toHaveText('{{temp.big}}');
    await expect(page.getByTestId('file-temp')).toContainText('Temporary · this window: sent from this window only, never uploaded. Gone when you close or reload it. Over 1 MB, so the request cannot keep it.');
    await expect(page.getByTestId('body-files-footer')).toContainText('This request keeps 0 of 5 files, up to 1 MB each.');
    await send(page);
    await expect(page.getByTestId('response-status')).toContainText('200');
    expect(hitsOn('/formbig')[0]?.body.length ?? 0).toBeGreaterThan(1024 * 1024);
    // Saving warns: the request keeps the name only.
    await page.getByTestId('request-save-btn').click();
    const warn = page.getByTestId('save-temps-dialog');
    await expect(warn.getByTestId('save-temps-text')).toHaveText('It uses 1 temporary file of this window. The request keeps its name only: after you close or reload this window the file is gone, and sending shows it as not set.');
    await expect(warn.getByTestId('save-temps-row-0')).toContainText('{{temp.big}}');
    await expect(warn.getByTestId('save-temps-row-0')).toContainText('big.txt · 1.0 MB');
    await warn.getByTestId('save-temps-without').click(); // Save the request without the file
    await page.getByTestId('save-req-name-input').fill('BigFileReq');
    await page.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: 'FormCol', exact: true }).click(); // nothing is preselected (EXPLORE-R3-SAVEPICK)
    await page.getByTestId('save-req-submit-btn').click();
    await expect(page.getByTestId('save-req-name-input')).toBeHidden();
    await page.reload();
    await expandNode(page, 'FormCol');
    await page.getByTestId('node-BigFileReq').click();
    await page.getByTestId('req-tab-body').click();
    await expect(page.getByTestId('file-var-missing')).toHaveText('{{temp.big}} was a temporary file of a window that was closed or reloaded. Choose the file again.');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('toast-error')).toContainText('Not sent');
    await expect(page.getByTestId('toast-error')).toContainText('was a temporary file of a window that was closed or reloaded');
    expect(hitsOn('/formbig')).toHaveLength(1);
  });

  test('[FILE-RELOAD] a reload during the upload leaves the file marked not saved, and the request still saves', async ({ page }) => {
    await fileRow(page, '/formreload');
    // The upload never reaches the server: the tab is reloaded while it is still in flight.
    await page.route('**/files/*', (route) => { if (route.request().method() !== 'PUT') return route.continue(); });
    await page.locator('input[type=file]').first().setInputFiles({ name: 'late.txt', mimeType: 'text/plain', buffer: Buffer.from('never-uploaded') });
    await expect(page.getByTestId('kv-file-state-0')).toContainText('Saving');
    await page.waitForFunction(() => Object.values(localStorage).some((v) => v.includes('late.txt'))); // the tab is persisted
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.reload();
    await page.getByTestId('req-tab-body').click();
    await expect(page.getByTestId('kv-file-missing-0')).toContainText('This file was not saved. Choose it again to send it.');
    await saveAndReopen(page, 'ReloadFileReq');
    await expect(page.getByTestId('kv-file-missing-0')).toBeVisible();
  });

  test('[FILE-ATTACH] binary body: the file is the whole body, Content-Type from the file unless set in Headers', async ({ page }) => {
    await fileRow(page, '/binary');
    await page.getByTestId('body-mode-binary').click();
    await expect(page.getByTestId('body-binary')).toContainText('Drop a file here');
    await page.getByTestId('body-binary-input').setInputFiles({ name: 'data.csv', mimeType: 'text/csv', buffer: Buffer.from('x,y\n1,2') });
    await expect(page.getByTestId('body-binary-state')).toHaveText('Saved with the request');
    await expect(page.getByTestId('body-binary-type')).toHaveText('Content-Type: text/csv · from the file');
    // UI-FILE-LAYOUT: the line wraps between words.
    await expect(page.getByTestId('body-binary-type')).toHaveCSS('word-break', 'normal');
    await saveAndReopen(page, 'BinaryReq');
    await expect(page.getByTestId('body-binary-card')).toContainText('data.csv');
    await send(page);
    await expect(page.getByTestId('response-status')).toContainText('200');
    const hit = hitsOn('/binary').at(-1);
    expect(hit?.body).toBe('x,y\n1,2');
    expect(hit?.headers['content-type']).toBe('text/csv');
  });

  // OBJ-TO-JSON: docs/plans/object-to-json-spec.md section 7 (P1-P9).
  test.describe('Convert object to JSON in the raw JSON body', () => {
    const btn = (page: Page) => page.getByTestId('body-object-to-json-btn');
    const beautify = (page: Page) => page.getByTitle('Beautify / format JSON');

    /** A saved POST request with this raw JSON body, Body tab open, editor ready. */
    async function openBody(page: Page, raw: string, env?: Array<Record<string, unknown>>, url = 'https://mock.test/x') {
      const s = await scene(page, { method: 'POST', url, body: { mode: 'raw', rawLanguage: 'json', raw } }, env);
      await page.getByTestId('req-tab-body').click();
      await page.locator('.monaco-editor').first().waitFor({ state: 'visible', timeout: 60000 });
      return s;
    }
    /** The editor's text, line by line in screen order (all lines must be on screen). */
    const editorText = (page: Page) => page.getByTestId('monaco-editor-container').first().locator('.view-lines').evaluate((el) =>
      [...el.querySelectorAll<HTMLElement>('.view-line')].map((l) => ({ top: parseFloat(l.style.top), t: l.innerText }))
        .sort((a, b) => a.top - b.top).map((x) => x.t.replace(/\u00a0/g, ' ')).join('\n'));
    /** Replaces a short one-line body by typing (headless macOS does not run Cmd+A as select-all in Monaco). */
    async function replaceBody(page: Page, text: string) {
      const old = await editorText(page);
      await page.getByTestId('monaco-editor-container').first().locator('.view-lines').click();
      await page.keyboard.press('End');
      for (let k = 0; k < old.length; k++) await page.keyboard.press('Backspace');
      await expect.poll(() => editorText(page)).toBe('');
      await page.keyboard.type(text, { delay: 30 });
    }
    /** Monaco binds undo to Cmd+Z only when the browser reports a Mac (headless Chromium on macOS does not; Electron does). */
    const undoKey = async (page: Page) => (await page.evaluate(() => navigator.userAgent.includes('Macintosh')) ? 'Meta+KeyZ' : 'Control+KeyZ');
    /** Screen point of line:column in the body editor (monospace: one character width per column). */
    const charPoint = (page: Page, line: number, col: number) => page.getByTestId('monaco-editor-container').first().locator('.view-lines').evaluate((el, [ln, c]) => {
      const lines = [...el.querySelectorAll<HTMLElement>('.view-line')].sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top));
      const row = lines[ln - 1], span = row.querySelector('span')!, box = row.getBoundingClientRect();
      const cw = span.getBoundingClientRect().width / span.textContent!.length;
      return { x: el.getBoundingClientRect().left + (c - 0.5) * cw, y: box.top + box.height / 2 };
    }, [line, col]);
    const focusInEditor = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('.monaco-editor'));

    test('[P1] hidden for JSON; appears after Beautify for a JS object without moving Beautify or the format select', async ({ page }) => {
      await openBody(page, '{"a":1}');
      await page.waitForTimeout(600);
      await expect(btn(page)).toHaveCount(0);
      // Edited JSON (the tab is dirty now, so nothing else on the page changes later): still no button.
      await replaceBody(page, '{"b":2}');
      await page.waitForTimeout(600);
      await expect(btn(page)).toHaveCount(0);
      const before = [await beautify(page).boundingBox(), await page.getByTestId('body-raw-language-select').boundingBox()];
      await replaceBody(page, '{a:1}');
      await expect(btn(page)).toBeVisible();
      await expect(btn(page)).toHaveText(/Convert object to JSON/);
      await expect(btn(page)).toHaveAttribute('aria-description', 'JavaScript object detected');
      await expect(btn(page)).toHaveAttribute('title', /This body is a JavaScript object, not JSON\. Convert object to JSON \(/);
      expect([await beautify(page).boundingBox(), await page.getByTestId('body-raw-language-select').boundingBox()]).toEqual(before);
      // Last item of the row: after Beautify and the "Insert file…" button that now follows it (FILE-VARS round 6).
      expect(await beautify(page).evaluate((b) => [b.nextElementSibling?.getAttribute('data-testid'), b.nextElementSibling?.nextElementSibling?.getAttribute('data-testid')])).toEqual(['body-insert-file', 'body-object-to-json-btn']);
      expect(await btn(page).evaluate((b) => b.nextElementSibling)).toBeNull();
    });

    test('[P2][P3] converts in place as one undo step; Ctrl/Cmd+Z and the toast Undo restore it and the button returns', async ({ page }) => {
      // Short enough that every line is on screen (editorText reads the drawn lines).
      const original = "{name:'itay', tags:['a',], geo:{lat:1,}}";
      const converted = '{\n  "name": "itay",\n  "tags": [\n    "a"\n  ],\n  "geo": {\n    "lat": 1\n  }\n}';
      await openBody(page, original);
      await expect(btn(page)).toBeVisible();
      await btn(page).click();
      await expect.poll(() => editorText(page)).toBe(converted);
      await expect(btn(page)).toHaveCount(0);
      await expect(page.getByTestId('toast-success').filter({ hasText: 'Converted to JSON - 4 keys quoted, 2 strings re-quoted, 2 trailing commas removed' })).toBeVisible();
      expect(await focusInEditor(page)).toBe(true);

      await page.keyboard.press(await undoKey(page));
      await expect.poll(() => editorText(page)).toBe(original);
      await expect(btn(page)).toBeVisible();

      await btn(page).click();
      await expect.poll(() => editorText(page)).toBe(converted);
      await page.getByTestId('toast-success').filter({ hasText: 'Converted to JSON' }).last().getByRole('button', { name: 'Undo' }).click();
      await expect.poll(() => editorText(page)).toBe(original);
      await expect(btn(page)).toBeVisible();
    });

    test('[P4] {{variables}} survive the conversion and are substituted on send', async ({ page }) => {
      await openBody(page, "{id: {{id}}, user: {name: '{{name}}', roles: [{r: {{role}}}]}}",
        [envVar('id', '7'), envVar('name', 'itay'), envVar('role', '3')], `${base()}/o2j`);
      await btn(page).click();
      await expect.poll(() => editorText(page)).toContain('"id": {{id}}');
      const text = await editorText(page);
      expect(text).toContain('"r": {{role}}');
      expect(text).toContain('"name": "{{name}}"');
      await send(page);
      await expect.poll(() => hitsOn('/o2j').length).toBe(1);
      expect(JSON.parse(hitsOn('/o2j')[0].body)).toEqual({ id: 7, user: { name: 'itay', roles: [{ r: 3 }] } });
    });

    test('[P5] JSON with a bare {{var}}: no button; Alt+Shift+J says it is already JSON and changes nothing', async ({ page }) => {
      await openBody(page, '{"a": {{x}}}');
      await page.waitForTimeout(600);
      await expect(btn(page)).toHaveCount(0);
      await page.getByTestId('monaco-editor-container').first().locator('.view-lines').click();
      await page.keyboard.press('Alt+Shift+KeyJ');
      await expect(page.getByTestId('toast-info').filter({ hasText: 'The body is already valid JSON - nothing to convert' })).toBeVisible();
      expect(await editorText(page)).toBe('{"a": {{x}}}');
      await expect(btn(page)).toHaveCount(0);
    });

    test('[P6] an unconvertible part: error toast with line and column, a marker there, the button stays; after the fix it converts', async ({ page }) => {
      await openBody(page, '{\n  user: {\n    id: 7,\n    name: userName,\n  }\n}');
      await expect(btn(page)).toBeVisible();
      await expect(btn(page)).toHaveAttribute('title', /some parts need fixing first/);
      await btn(page).click();
      await expect(page.getByTestId('toast-error').filter({ hasText: 'Cannot convert to JSON - line 4, column 11: "userName" is a JavaScript variable - write a value or {{userName}}' })).toBeVisible();
      expect(await editorText(page)).toBe('{\n  user: {\n    id: 7,\n    name: userName,\n  }\n}');
      await expect(btn(page)).toBeVisible();
      // The marker (owner objectToJson) sits at 4:11 on "userName": hovering there shows its message.
      const at = await charPoint(page, 4, 11);
      await page.mouse.move(at.x, at.y);
      await expect(page.locator('.monaco-hover').filter({ hasText: 'is a JavaScript variable - write a value or {{userName}}' }).first()).toBeVisible({ timeout: 10000 });

      // Fix it: double-click selects the word, typing replaces it.
      await page.mouse.dblclick(at.x, at.y);
      await page.keyboard.type("'x'");
      await expect(btn(page)).toBeVisible();
      await btn(page).click();
      await expect.poll(() => editorText(page)).toBe('{\n  "user": {\n    "id": 7,\n    "name": "x"\n  }\n}');
      await expect(btn(page)).toHaveCount(0);
    });

    test('[JSON-VAR] a {{variable}} without quotes is not marked as broken JSON, Beautify keeps it, and environment variables lead the {{ list', async ({ page }) => {
      await openBody(page, '{"Id": 1, "Price": }', [envVar('phone', '555')]);
      const squiggles = page.getByTestId('monaco-editor-container').first().locator('.squiggly-error');
      await expect(squiggles.first()).toBeVisible();
      await replaceBody(page, '{"Id": 1, "Customer": {{phone}}, "Price": 10.00');
      await page.keyboard.press('End');
      await expect.poll(() => editorText(page)).toBe('{"Id": 1, "Customer": {{phone}}, "Price": 10.00}');
      await page.waitForTimeout(1500);
      await expect(squiggles).toHaveCount(0);
      await beautify(page).click();
      await expect.poll(() => editorText(page)).toBe('{\n  "Id": 1,\n  "Customer": {{phone}},\n  "Price": 10\n}');
      // Typing {{ lists the environment variable before the dynamic ones ($guid...).
      // The Beautify button holds the focus after its click: click into the editor to type there.
      await page.getByTestId('monaco-editor-container').first().locator('.view-lines').click();
      await page.keyboard.press('Control+End');
      await page.keyboard.type(' {{');
      const first = page.locator('.suggest-widget .monaco-list-row').first();
      await expect(first).toContainText('phone');
    });

    test('[JSON-VAR-QUOTES] picking a text variable in JSON adds quotes; a number, an unknown name or one already in quotes does not; Settings > Features turns it off', async ({ page }) => {
      await openBody(page, '{}', [envVar('name', 'itay'), envVar('count', '5')]);
      const pick = async (typed: string, name: string) => {
        await page.keyboard.type(typed, { delay: 30 });
        await expect(page.locator('.suggest-widget')).toBeVisible();
        await page.keyboard.type(name.slice(0, 3));
        await expect(page.locator('.suggest-widget .monaco-list-row.focused')).toContainText(name);
        await page.keyboard.press('Enter');
      };
      await replaceBody(page, '{"a": ');
      await pick('{{', 'name');
      await page.keyboard.type(', "b": ');
      await pick('{{', 'count');
      await page.keyboard.type(', "c": "');
      await pick('{{', 'name');
      await expect.poll(() => editorText(page)).toMatch(/^\{"a": "\{\{name\}\}", "b": \{\{count\}\}, "c": "\{\{name\}\}"/);

      await page.getByTestId('settings-btn').click();
      const toggle = page.getByTestId('global-quote-text-variables');
      await expect(toggle).toBeChecked();
      await toggle.click();
      await expect(toggle).not.toBeChecked();
      await page.getByTestId('global-settings-close-btn').click();
      await replaceBody(page, '{"a": ');
      await pick('{{', 'name');
      await expect.poll(() => editorText(page)).toMatch(/^\{"a": \{\{name\}\}/);
    });

    test('[P7] never in XML, Text or JavaScript; back in JSON it appears', async ({ page }) => {
      await openBody(page, '{a:1}');
      await expect(btn(page)).toBeVisible();
      for (const fmt of ['xml', 'text', 'javascript']) {
        await page.getByTestId('body-raw-language-select').selectOption(fmt);
        await page.waitForTimeout(400);
        await expect(btn(page)).toHaveCount(0);
      }
      await page.getByTestId('body-raw-language-select').selectOption('json');
      await expect(btn(page)).toBeVisible();
    });

    test('[P8] a body over 256 KB: no button; the editor menu entry and Alt+Shift+J still convert', async ({ page }) => {
      const rows = Array.from({ length: 5000 }, (_, k) => `  { id: ${k}, name: 'user ${k}', tags: ['a', 'b'], city: 'Tel Aviv', zip: '${60000 + k}' },`);
      const big = `[\n${rows.join('\n')}\n]`;
      expect(big.length).toBeGreaterThan(256 * 1024);
      await openBody(page, big);
      await expect(page.locator('.view-lines')).toContainText("id: 0, name: 'user 0'");
      await page.waitForTimeout(800);
      await expect(btn(page)).toHaveCount(0);

      await page.getByTestId('monaco-editor-container').first().click({ button: 'right', position: { x: 120, y: 30 } });
      const item = page.locator('.monaco-menu .action-label', { hasText: 'Convert object to JSON' });
      await item.hover();
      await page.waitForTimeout(300); // Monaco's menu ignores a click that comes right after it opens
      await item.click();
      await expect(page.getByTestId('toast-success').filter({ hasText: 'Converted to JSON' })).toBeVisible();
      await expect(page.locator('.view-lines')).toContainText('"id": 0', { timeout: 15000 });
      await expect(btn(page)).toHaveCount(0);

      await page.keyboard.press(await undoKey(page));
      await expect(page.locator('.view-lines')).toContainText("id: 0, name: 'user 0'");
      await page.keyboard.press('Alt+Shift+KeyJ');
      await expect(page.locator('.view-lines')).toContainText('"id": 0', { timeout: 15000 });
    });

    test('[OBJ-TO-JSON-INDENT] a body typed in a new tab converts with 2 spaces, like a saved one', async ({ page }) => {
      await newRequestPage(page);
      await page.getByTestId('req-tab-body').click();
      await page.getByTestId('body-mode-raw').click();
      await page.locator('.monaco-editor').first().waitFor({ state: 'visible', timeout: 60000 });
      await page.getByTestId('monaco-editor-container').first().locator('.view-lines').click();
      await expect(page.locator('.monaco-editor.focused')).toBeVisible();
      await page.keyboard.type('{a:{b:1}}', { delay: 30 });
      await btn(page).click();
      await expect.poll(() => editorText(page)).toBe('{\n  "a": {\n    "b": 1\n  }\n}');
    });

    test('[OBJ-TO-JSON-INDENT] the indent comes from the body text when converting, not from what the editor loaded first', async ({ page }) => {
      await openBody(page, '{\n    "x": 1\n}'); // 4-space body: the editor model detects tab size 4
      await replaceBody(page, '{a:{b:1}}');
      await btn(page).click();
      await expect.poll(() => editorText(page)).toBe('{\n  "a": {\n    "b": 1\n  }\n}');
    });

    test('[OBJ-TO-JSON-INDENT] a body that already uses 4 spaces keeps them', async ({ page }) => {
      await openBody(page, '{\n    a: {b:1}\n}');
      await btn(page).click();
      await expect.poll(() => editorText(page)).toBe('{\n    "a": {\n        "b": 1\n    }\n}');
    });

    test('[OBJ-TO-JSON-INDENT] a CRLF body converts to LF line endings, like Beautify', async ({ page }) => {
      await openBody(page, '{a:1,\r\n b:2}', undefined, `${base()}/crlf`);
      await btn(page).click();
      await expect.poll(() => editorText(page)).toBe('{\n  "a": 1,\n  "b": 2\n}');
      await send(page);
      await expect.poll(() => hitsOn('/crlf').length).toBe(1);
      expect(hitsOn('/crlf')[0].body).toBe('{\n  "a": 1,\n  "b": 2\n}');
    });

    test('[P9] the public share page: typing a JS object shows the button and converts the draft body', async ({ page }) => {
      const { colId } = await openBody(page, '');
      const res = await page.request.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 7, accessCode: { enabled: false } } });
      expect(res.ok(), await res.text()).toBeTruthy();
      const b = await res.json();
      await page.goto(`/share/${b.shortId ?? b.url?.split('/').pop()}`);
      const row = page.getByTestId('shared-request-row').filter({ hasText: 'Req' });
      await row.getByTestId('shared-request-edit-toggle').click();
      await row.getByTestId('shared-tab-body').click();
      await row.locator('.monaco-editor').first().waitFor({ state: 'visible', timeout: 60000 });
      await row.getByTestId('monaco-editor-container').locator('.view-lines').click();
      await expect(row.locator('.monaco-editor.focused')).toBeVisible();
      await page.keyboard.type('{a:1}', { delay: 30 });
      await expect(row.locator('.view-lines')).toContainText('{a:1}');
      await expect(row.getByTestId('body-object-to-json-btn')).toBeVisible();
      await row.getByTestId('body-object-to-json-btn').click();
      await expect(row.locator('.view-lines')).toContainText('"a": 1');
      await expect(row.getByTestId('body-object-to-json-btn')).toHaveCount(0);
      await expect(row.getByTestId('shared-tab-changed-body')).toBeVisible();
    });
  });

});

test.describe("request-body-wire", () => {
// Bug: a raw body whose language is JSON (the editor's default, shown as "json")
// was sent with no Content-Type header, so fetch() defaulted it to text/plain.
// The language dropdown only sets the header when it is changed explicitly.
test('a raw JSON body is sent with Content-Type application/json by default', async ({ page }) => {
  await registerUser(page, 'rawjson');
  await page.getByTestId('new-tab-btn').click();

  await page.getByTestId('method-select').selectOption('POST');
  await page.getByTestId('request-url-input').fill('http://localhost:12345/echo');
  await page.getByTestId('req-tab-body').click();
  await page.getByTestId('body-mode-raw').click();
  await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
  await page.keyboard.type('{"test": "data"}');

  await page.route('**/echo', (route) => route.fulfill({ status: 200, body: 'ok' }));
  const sent = page.waitForRequest((r) => r.url().includes('/echo'));
  await page.getByTestId('request-send-btn').click();
  expect((await sent).headers()['content-type']).toBe('application/json');
});


const formBody = (rows: unknown[]) => ({
  method: 'POST',
  headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }],
  body: { mode: 'form-data', formData: rows },
});

// QA-50: a manual Content-Type header overrode the form-data mode, and empty form-data sent a boundary-only body.
test('QA-50: form-data is sent as multipart even with a manual Content-Type header', async ({ page }) => {
  const seen = await mockServer(page);
  await scene(page, formBody([{ key: 'a', value: '1', enabled: true, type: 'text' }]));
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200');
  expect(seen.at(-1)!.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
});

test('QA-50: form-data with no rows sends no body', async ({ page }) => {
  const seen = await mockServer(page);
  await scene(page, formBody([]));
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200');
  expect(seen.at(-1)!.body).toBeNull();
});


// QA-41: params saved on a request were not sent when the stored URL has no query string.
test('QA-41: saved enabled params are sent when the URL has no query', async ({ page }) => {
  const seen = await mockServer(page);
  await scene(page, {
    url: 'https://mock.test/params-only',
    params: [{ key: 'p1', value: 'a', enabled: true }, { key: 'p2', value: 'b', enabled: true }, { key: 'off', value: 'x', enabled: false }],
  });
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200');
  expect(seen.at(-1)!.url).toBe('https://mock.test/params-only?p1=a&p2=b');
});


test.describe('Edge Cases', () => {
  test('Strip JSON comments from request body', async ({ page }) => {
    // Register and login
    await registerUser(page, 'edge', 'Edge User');

    // Mock the actual target — there is no server-side proxy relay, the
    // browser transport does a direct fetch(url).
    let requestBodyReceived: string | null = null;
    await page.route('**/api', async (route) => {
      requestBodyReceived = route.request().postData();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true }),
      });
    });

    // Create Request
    await page.getByTestId('create-request-btn').click();
    await page.getByTestId('method-select').selectOption('POST');
    await page.getByTestId('request-url-input').fill('https://example.com/api');
    
    // Select Body tab
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-raw').click();
    
    // Make sure JSON is selected
    await page.getByTestId('body-raw-language-select').selectOption('json');

    // Type JSON with comments in Monaco. Pasting (rather than typing
    // character-by-character) avoids Monaco's auto-closing-bracket and
    // auto-indent features mangling the text — typing a literal "{" or
    // Enter triggers those and produces extra braces/indentation.
    const jsonWithComments = `{
      // This is a comment
      "key": "value",
      /* Block comment */
      "number": 42
    }`;
    await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.evaluate((text) => navigator.clipboard.writeText(text), jsonWithComments);
    await page.keyboard.press('ControlOrMeta+V');

    // Send request
    await page.getByTestId('request-send-btn').click();

    // Verify response arrives
    await expect(page.getByTestId('response-body-viewer')).toContainText('success');

    // Verify the stripped request body
    expect(requestBodyReceived).not.toBeNull();
    const parsedBody = JSON.parse(requestBodyReceived);
    expect(parsedBody.key).toBe('value');
    expect(parsedBody.number).toBe(42);
    expect(requestBodyReceived).not.toContain('// This is a comment');
    expect(requestBodyReceived).not.toContain('/* Block comment */');
  });
});
});

test.describe("request-api-validation", () => {
test.describe('saving a request that was deleted', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  let seq = 0;
  const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
  const ip = () => `10.${200 + (seq % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

  async function anon(): Promise<APIRequestContext> {
    return pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
  }

  async function newUser(prefix: string) {
    const email = `${uniq(prefix)}@example.com`;
    const ctx = await anon();
    const res = await registerApi(ctx, { name: 'QA User', email, password: 'password123' });
    expect(res.status(), 'register').toBe(201);
    const body = await res.json();
    return { ctx, email, id: (body.user?.id ?? body.user?._id) as string };
  }

  async function newWorkspace(ctx: APIRequestContext, name = uniq('ws')) {
    const res = await ctx.post('/api/workspaces', { data: { name } });
    expect(res.ok(), 'create workspace').toBeTruthy();
    const ws = await res.json();
    return (ws.id ?? ws._id) as string;
  }

  test('[D6.3] saving a request that someone else deleted answers a clean 404', async () => {
    const { ctx } = await newUser('d63');
    const wsId = await newWorkspace(ctx);
    const col = await (await ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C' } })).json();
    const colId = col.id ?? col._id;
    const r = await (await ctx.post(`/api/collections/${colId}/requests`, { data: { name: 'R', method: 'GET', url: 'http://x' } })).json();
    const rid = r.id ?? r._id;
    await ctx.delete(`/api/requests/${rid}`);
    expect((await ctx.put(`/api/requests/${rid}`, { data: { name: 'again' } })).status()).toBe(404);
  });
});

/**
 * Q7.7: malformed ids (NUL byte) in the path used to reach the DB layer and be
 * logged as internal 500s in Admin -> Errors. They must be rejected with a 4xx.
 * The fperrors guard in fixtures.ts additionally fails the test if any 5xx
 * group is recorded during it.
 */
test.describe('Q7.7 no internal 500s from malformed input', () => {
  test('[Q7.7] NUL-byte ids on share/fork routes return 4xx, not 500', async () => {
    const ctx = await pwRequest.newContext({
      baseURL: API_URL,
      extraHTTPHeaders: { 'X-Forwarded-For': `10.${240 + Math.floor(Math.random() * 10)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` },
    });
    const share = await ctx.get('/api/share/%00');
    expect(share.status()).toBeGreaterThanOrEqual(400);
    expect(share.status()).toBeLessThan(500);
    const fork = await ctx.post('/api/collections/%00/fork', { data: { targetWorkspaceId: 'x' } });
    expect(fork.status()).toBeGreaterThanOrEqual(400);
    expect(fork.status()).toBeLessThan(500);
  });
});

/**
 * Embedded NUL characters inside JSON string values (ids in the body) used to
 * reach raw SQL and surface as 500s (SQLITE_ERROR unrecognized token) on
 * POST /collections/:id/fork and PUT /requests/:id. Every case below must be a 4xx.
 */
test.describe('Q7.7 fork / request update-delete never answer 5xx', () => {
  test('[Q7.7] fork, PUT and DELETE request reject bad input with 4xx', async () => {
    test.setTimeout(120000);
    const idOf = (o: any) => (o.id ?? o._id) as string;
    const ctx = await pwRequest.newContext({
      baseURL: API_URL,
      extraHTTPHeaders: { 'X-Forwarded-For': `10.${200 + Math.floor(Math.random() * 40)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` },
    });
    const email = `q77_${Date.now()}_${Math.floor(Math.random() * 1e5)}@example.com`;
    expect((await registerApi(ctx, { name: 'Q77', email, password: 'password123' })).status()).toBe(201);
    const personal = idOf((await (await ctx.get('/api/workspaces')).json()).find((w: any) => w.isPersonal));
    const shared = idOf(await (await ctx.post('/api/workspaces', { data: { name: `q77sh${Date.now()}` } })).json());
    const col = idOf(await (await ctx.post(`/api/workspaces/${shared}/collections`, { data: { name: 'c' } })).json());
    const pcol = idOf(await (await ctx.post(`/api/workspaces/${personal}/collections`, { data: { name: 'pc' } })).json());
    const req1 = idOf(await (await ctx.post(`/api/collections/${col}/requests`, { data: { name: 'r', method: 'GET', url: 'http://x' } })).json());

    const NUL = String.fromCharCode(0);
    const results: Array<[string, number]> = [];
    const rec = async (label: string, p: Promise<{ status(): number }>) => { results.push([label, (await p).status()]); };
    const fork = (b: any, id = col) => ctx.post(`/api/collections/${id}/fork`, { data: b });
    const put = (id: string, b: any) => ctx.put(`/api/requests/${id}`, { data: b });

    await rec('fork targetWorkspaceId NUL', fork({ targetWorkspaceId: NUL }));
    await rec('fork copyEnvironmentId NUL', fork({ targetWorkspaceId: personal, copyEnvironmentId: NUL }));
    await rec('fork name NUL', fork({ targetWorkspaceId: personal, name: `a${NUL}b` }));
    await rec('fork empty body', fork({}));
    await rec('fork wrong type', fork({ targetWorkspaceId: 5 }));
    await rec('fork unknown workspace', fork({ targetWorkspaceId: 'nope' }));
    await rec('fork unknown collection', fork({ targetWorkspaceId: personal }, 'nope'));
    await rec('fork personal source', fork({ targetWorkspaceId: personal }, pcol));
    await rec('put collectionId NUL', put(req1, { collectionId: NUL }));
    await rec('put folderId NUL', put(req1, { folderId: NUL }));
    await rec('put name NUL', put(req1, { name: `a${NUL}b` }));
    await rec('put unknown collection', put(req1, { collectionId: 'nope' }));
    await rec('put foreign-workspace collection', put(req1, { collectionId: pcol }));
    await rec('put unknown folder', put(req1, { folderId: 'nope' }));
    await rec('put unknown request', put('nope', { name: 'x' }));
    await rec('put wrong type', put(req1, { params: 'x' }));
    await rec('delete unknown request', ctx.delete('/api/requests/nope'));
    await rec('delete NUL id', ctx.delete('/api/requests/a%00b'));
    await rec('delete ok', ctx.delete(`/api/requests/${req1}`));
    await rec('delete twice', ctx.delete(`/api/requests/${req1}`));

    for (const [label, status] of results) {
      expect(status, `${label} -> ${status}`).toBeLessThan(500);
    }
    // the NUL-bearing ones must be rejected outright
    const byLabel = Object.fromEntries(results);
    for (const l of ['fork targetWorkspaceId NUL', 'fork copyEnvironmentId NUL', 'put collectionId NUL', 'put folderId NUL']) {
      expect(byLabel[l], l).toBe(400);
    }
  });
});
});

/** FILE-VARS phase 3: a file field or the binary body sent from a file variable. */
test.describe('[FILE-VARS] file variables in file fields', () => {
  const xml = Buffer.from('<doc>contract</doc>');
  const reopen = async (page: Page) => {
    await page.reload();
    await expandNode(page, 'Col');
    await page.getByTestId('node-Req').click();
    await page.getByTestId('req-tab-body').click();
  };

  test('[FILE-VARS] Choose file lists the file variables; the row and the binary body send the variable\'s file, and the request keeps the name only', async ({ page }) => {
    const seen = await mockServer(page);
    const { wsId, reqId } = await scene(page, { method: 'POST', body: { mode: 'form-data', formData: [{ key: 'doc', value: '', type: 'file', enabled: true }] } });
    await fileVar(page, wsId, 'contract', xml, { name: 'contract.xml', contentType: 'application/xml', mode: 'asis' });
    await reopen(page);
    await page.getByTestId('kv-file-0-btn').click();
    const menu = page.getByTestId('choose-menu');
    await expect(menu.getByTestId('choose-computer')).toHaveText('From computer…');
    await expect(menu.getByTestId('choose-var-contract')).toContainText('{{contract}}');
    await expect(menu.getByTestId('choose-var-contract')).toContainText('contract.xml · 19 B · Global');
    await menu.getByTestId('choose-var-contract').click();
    await expect(page.getByTestId('file-var-chip')).toHaveText('{{contract}}');
    await expect(page.getByTestId('file-var-from')).toHaveText('From the variable, in Global');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    expect(seen.at(-1)!.body).toContain('filename="contract.xml"');
    expect(seen.at(-1)!.body).toContain('<doc>contract</doc>');

    await page.getByTestId('request-save-btn').click();
    await expect.poll(async () => (await (await page.request.get(`/api/requests/${reqId}`)).json()).body?.formData?.[0]).toEqual({ key: 'doc', value: '', enabled: true, type: 'file', var: 'contract' });
    await reopen(page);
    await expect(page.getByTestId('file-var-chip')).toHaveText('{{contract}}');

    await page.getByTestId('body-mode-binary').click();
    await page.getByTestId('body-binary-choose').click();
    await page.getByTestId('choose-var-contract').click();
    await expect(page.getByTestId('body-binary-card')).toContainText('From the variable, in Global');
    await expect(page.getByTestId('body-binary-type')).toHaveText('Content-Type: application/xml · from the file');
    await page.getByTestId('request-send-btn').click();
    await expect.poll(() => seen.at(-1)!.body).toBe('<doc>contract</doc>');
    expect(seen.at(-1)!.headers['content-type']).toBe('application/xml');
  });

  test('[FILE-VARS] a row whose variable is not set in the chosen environment says so, and Send is blocked', async ({ page }) => {
    const seen = await mockServer(page);
    const { wsId } = await scene(page, { method: 'POST', body: { mode: 'form-data', formData: [{ key: 'doc', value: '', type: 'file', enabled: true, var: 'contract' }] } }, [envVar('host', 'h')]);
    const envId = (await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json())[0]._id;
    expect((await page.request.patch(`/api/environments/${envId}/variables`, { data: { key: 'contract', set: { key: 'contract', enabled: true, file: { name: 'contract.xml', contentType: 'application/xml', mode: 'base64' } } } })).ok()).toBeTruthy();
    await reopen(page);
    await expect(page.getByTestId('file-var-missing')).toHaveText('{{contract}} is not set in EnvA. Choose an environment that has it, or another file.');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('toast-error')).toContainText('Not sent');
    expect(seen).toHaveLength(0);
  });

  test('[FILE-VARS] the server counts files a request keeps and variables it names together, up to 5; temporary names do not count', async ({ page }) => {
    const { reqId } = await scene(page, { method: 'POST' });
    const rows = (names: string[]) => ({ mode: 'form-data', formData: names.map((n, i) => ({ key: `f${i}`, value: '', type: 'file', enabled: true, var: n })) });
    const six = await page.request.put(`/api/requests/${reqId}`, { data: { body: rows(['a', 'b', 'c', 'd', 'e', 'f']) } });
    expect(six.status()).toBe(400);
    expect((await six.json()).message).toMatch(/up to 5 files/);
    expect((await page.request.put(`/api/requests/${reqId}`, { data: { body: rows(['a', 'b', 'c', 'd', 'e', 'temp.x', 'temp.y']) } })).ok()).toBeTruthy();
  });

  // ---- Round 6: finding a file from the right-click menu ----
  const savedRaw = async (page: Page, reqId: string) => (await (await page.request.get(`/api/requests/${reqId}`)).json()).body?.raw;
  /** Right-clicks in the body editor at `line` (1-based), `x` pixels into the text, and returns the entries of Monaco's menu. */
  const editorMenu = async (page: Page, line: number, x: number) => {
    const lines = page.locator('.view-lines').first();
    const height = (await page.locator('.view-line').first().boundingBox())!.height;
    await lines.click({ button: 'right', position: { x, y: height * (line - 0.5) } });
    const labels = page.locator('.monaco-menu .action-label');
    await expect(labels.first()).toBeVisible();
    return labels;
  };
  /** Puts the caret at the end of `line`. */
  const caretAtEnd = async (page: Page, line: number) => {
    const height = (await page.locator('.view-line').first().boundingBox())!.height;
    await page.locator('.view-lines').first().click({ position: { x: 400, y: height * (line - 0.5) } });
  };
  const pickEntry = async (page: Page, testId: string) => {
    const item = page.getByTestId(testId);
    await item.hover();
    await page.waitForTimeout(300); // Monaco's menu ignores a click that comes right after it opens
    await item.click();
  };

  test('[FILE-VARS] right-click in a text body: Insert file… and Insert variable… come first; inside a {{token}} it is Put a file here…, and the whole token is replaced', async ({ page }) => {
    const { wsId, reqId } = await scene(page, { method: 'POST', body: { mode: 'raw', rawLanguage: 'text', raw: '{{terms}}\nend' } });
    await fileVar(page, wsId, 'terms', Buffer.from('terms-file'), { name: 'terms.pdf', contentType: 'application/pdf' });
    await fileVar(page, wsId, 'logo', Buffer.from('logo-file'), { name: 'logo.png', contentType: 'image/png' });
    await reopen(page);
    await expect(page.locator('.view-lines').first()).toContainText('{{terms}}');

    // Inside the token (a few characters in): the first entry replaces it whole.
    let labels = await editorMenu(page, 1, 30);
    await expect(labels.nth(0)).toHaveText('Put a file here…');
    await expect(labels.nth(1)).toHaveText('Insert variable…');
    await pickEntry(page, 'ctx-insert-file');
    const list = page.getByTestId('insert-file-menu');
    await expect(list).toContainText('Put a file here, instead of {{terms}}');
    await expect(list.getByTestId('insert-file-computer')).toBeFocused();
    await expect(list.getByTestId('insert-file-logo')).toContainText('logo.png · 9 B · 12 B as base64 · Global');
    await list.getByTestId('insert-file-logo').click();
    await expect(page.getByTestId('toast-success').filter({ hasText: 'Replaced {{terms}} with {{logo}}' })).toBeVisible();
    await page.getByTestId('request-save-btn').click();
    await expect.poll(() => savedRaw(page, reqId)).toBe('{{logo}}\nend');

    // On plain text: Insert file… at the caret; Escape gives the editor back.
    labels = await editorMenu(page, 2, 400);
    await expect(labels.nth(0)).toHaveText('Insert file…');
    await expect(labels.nth(1)).toHaveText('Insert variable…');
    await pickEntry(page, 'ctx-insert-file');
    await expect(list).toContainText('Insert file');
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await caretAtEnd(page, 2);
    await page.keyboard.type('!');
    await editorMenu(page, 2, 400);
    await pickEntry(page, 'ctx-insert-file');
    await list.getByTestId('insert-file-terms').click();
    await expect(page.getByTestId('toast-success').filter({ hasText: 'Inserted {{terms}}' })).toBeVisible();
    await page.getByTestId('request-save-btn').click();
    await expect.poll(() => savedRaw(page, reqId)).toBe('{{logo}}\nend!{{terms}}');
  });

  test('[FILE-VARS] Insert variable… closed with nothing picked leaves no "{{" behind', async ({ page }) => {
    const { reqId } = await scene(page, { method: 'POST', body: { mode: 'raw', rawLanguage: 'text', raw: 'start' } }, [envVar('host', 'h')]);
    await page.getByTestId('req-tab-body').click();
    await expect(page.locator('.view-lines').first()).toContainText('start');
    await editorMenu(page, 1, 400);
    await pickEntry(page, 'ctx-insert-variable');
    await expect(page.locator('.suggest-widget')).toBeVisible();
    await expect(page.locator('.view-lines')).toContainText('start{{');
    await page.keyboard.press('Escape');
    await expect(page.locator('.suggest-widget')).toBeHidden();
    await expect(page.locator('.view-lines')).toHaveText('start');
    // Picking a name still works.
    await editorMenu(page, 1, 400);
    await pickEntry(page, 'ctx-insert-variable');
    await expect(page.locator('.suggest-widget')).toBeVisible();
    await page.keyboard.type('hos');
    await page.keyboard.press('Enter');
    await page.getByTestId('request-save-btn').click();
    await expect.poll(() => savedRaw(page, reqId)).toBe('start{{host}}');
  });

  test('[FILE-VARS] with no file variables the Insert file list says what one is, and Open Globals opens the Add variable menu', async ({ page }) => {
    await scene(page, { method: 'POST', body: { mode: 'raw', rawLanguage: 'json', raw: '{}' } });
    await page.getByTestId('req-tab-body').click();
    const button = page.getByTestId('body-insert-file');
    await expect(button).toHaveText('Insert file…');
    await expect(button).toHaveAttribute('title', 'Put a file into the body at the cursor. Also on the right-click menu.');
    await button.click();
    const list = page.getByTestId('insert-file-menu');
    await expect(list.getByTestId('insert-file-computer')).toHaveText('From computer…');
    const empty = list.getByTestId('insert-no-vars');
    await expect(empty).toContainText('No file variables yet');
    await expect(empty).toContainText('A file variable keeps a file once, so every request can use it by name.');
    await expect(empty).toContainText('To add one, choose From computer… above, then “As a variable”. Or add it in Global.');
    await list.getByTestId('insert-open-globals').click();
    await expect(list).toBeHidden();
    await expect(page.getByTestId('add-var-menu')).toBeVisible();
    await expect(page.getByTestId('add-var-file')).toBeVisible();
  });

  test('[FILE-VARS] a file written out as base64 gets a bar: Put a file here… replaces the whole run with the variable', async ({ page }) => {
    const run = Buffer.alloc(300, 'x').toString('base64');
    const { wsId, reqId } = await scene(page, { method: 'POST', body: { mode: 'raw', rawLanguage: 'json', raw: `{\n  "doc": "${run}"\n}` } });
    await fileVar(page, wsId, 'terms', Buffer.from('terms-file'), { name: 'terms.pdf', contentType: 'application/pdf' });
    await reopen(page);
    const bar = page.getByTestId('b64-hint-body');
    await expect(bar).toContainText('Line 2 has a file written out as base64 (300 B · 400 B as base64).');
    await expect(bar.getByTestId('b64-keep-body')).toHaveText('Keep this one as a variable');
    await bar.getByTestId('b64-replace-body').click();
    const list = page.getByTestId('insert-file-menu');
    await expect(list).toContainText('Put a file here, instead of the base64');
    await list.getByTestId('insert-file-terms').click();
    await expect(page.getByTestId('toast-success').filter({ hasText: 'Replaced the base64 on line 2 with {{terms}}' })).toBeVisible();
    await expect(bar).toHaveCount(0);
    await page.getByTestId('request-save-btn').click();
    await expect.poll(() => savedRaw(page, reqId)).toBe('{\n  "doc": "{{terms}}"\n}');
  });

  test('[FILE-VARS] the "as is" warnings switch the variable to base64 in place, for every request, with Undo', async ({ page }) => {
    const { wsId } = await scene(page, { method: 'POST', body: { mode: 'raw', rawLanguage: 'json', raw: '{ "stamp": "{{stamp}}", "contract": "{{contract}}" }' } });
    await fileVar(page, wsId, 'stamp', Buffer.from('png-bytes'), { name: 'stamp.png', contentType: 'image/png', mode: 'asis' });
    await fileVar(page, wsId, 'contract', xml, { name: 'contract.xml', contentType: 'application/xml', mode: 'asis' });
    await reopen(page);
    const modeOf = async (key: string) => (await (await page.request.get(`/api/workspaces/${wsId}/global-environment`)).json()).variables.find((v: any) => v.key === key)?.file?.mode;
    // Not a text file: Send would stop.
    const notText = page.getByTestId('asis-warning');
    await expect(notText).toContainText('{{stamp}} is set to “as is”, but it is not a text file (image/png). Send stops until you switch it to base64.');
    await expect(notText.getByTestId('asis-to-b64-stamp')).toHaveText('Switch {{stamp}} to base64');
    // A text file between JSON quotes: a warning only.
    const inJson = page.getByTestId('asis-in-json-warning');
    await expect(inJson).toContainText('{{contract}} goes in as is, inside quotes in a JSON body. Quotes or line breaks in contract.xml will break the JSON.');

    await inJson.getByTestId('asis-to-b64-contract').click();
    const done = page.getByTestId('toast-success').filter({ hasText: '{{contract}} now gives base64' });
    await expect(done).toContainText('Changed in Global, for every request that uses it.');
    await expect.poll(() => modeOf('contract')).toBe('base64');
    await expect(inJson).toHaveCount(0);
    await done.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => modeOf('contract')).toBe('asis');
    await expect(inJson).toBeVisible();

    await notText.getByTestId('asis-to-b64-stamp').click();
    await expect.poll(() => modeOf('stamp')).toBe('base64');
    await expect(notText).toHaveCount(0);
  });

  test('[FILE-VARS] right-click on a form-data file field or the binary body opens the Choose file list, with its heading and the empty state', async ({ page }) => {
    await scene(page, { method: 'POST', body: { mode: 'form-data', formData: [{ key: 'doc', value: '', type: 'file', enabled: true }] } });
    await page.getByTestId('req-tab-body').click();
    // The Key field ends before its Text/File type list, so its focus ring does not cover the list.
    await page.getByLabel('Key, row 1').focus();
    const keyBox = (await page.getByLabel('Key, row 1').boundingBox())!;
    const typeBox = (await page.getByLabel('Type, row 1').boundingBox())!;
    expect(keyBox.x + keyBox.width).toBeLessThanOrEqual(typeBox.x);
    await page.getByTestId('kv-file-0-btn').click({ button: 'right' });
    const menu = page.getByTestId('choose-menu');
    await expect(menu.getByTestId('choose-menu-head')).toHaveText('Choose file');
    await expect(menu.getByTestId('choose-computer')).toHaveText('From computer…');
    const empty = menu.getByTestId('choose-no-vars');
    await expect(empty).toContainText('No file variables yet');
    await expect(empty).toContainText('To add one, choose From computer… above, then “Save as variable”. Or add it in Global.');
    await expect(menu.getByTestId('choose-open-globals')).toHaveText('Open Global');
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    // The button itself opens the list with no heading.
    await page.getByTestId('kv-file-0-btn').click();
    await expect(menu).toBeVisible();
    await expect(menu.getByTestId('choose-menu-head')).toHaveCount(0);
    // The list is drawn above the key/value table, not clipped by it: its items take the clicks where they show.
    const item = menu.getByTestId('choose-computer');
    const box = (await item.boundingBox())!;
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[data-testid="choose-computer"]') !== null, [box.x + box.width / 2, box.y + box.height / 2])).toBe(true);
    // Keyboard: focus goes to the first item, arrows move, Escape returns to the button.
    await expect(item).toBeFocused();
    await page.keyboard.press('End');
    await expect(item).not.toBeFocused();
    await page.keyboard.press('Home');
    await expect(item).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('kv-file-0-btn')).toBeFocused();

    await page.getByTestId('kv-file-0').setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('aaa') });
    await page.getByTestId('file-name').click({ button: 'right' });
    await expect(menu.getByTestId('choose-menu-head')).toHaveText('Replace the file');
    await page.keyboard.press('Escape');

    await page.getByTestId('body-mode-binary').click();
    await page.getByTestId('body-binary').click({ button: 'right' });
    await expect(menu.getByTestId('choose-menu-head')).toHaveText('Choose file');
    await menu.getByTestId('choose-open-globals').click();
    await expect(page.getByTestId('add-var-menu')).toBeVisible();
  });
});

test('[UX-1230-25] a focused body editor says how Tab gets out of it, and that key does', async ({ page }) => {
  await registerUser(page, 'tabhint');
  await page.getByTestId('create-request-btn').click();
  await page.getByTestId('req-tab-body').click();
  await page.getByTestId('body-mode-raw').click();
  const box = page.getByTestId('monaco-editor-container');
  const hint = page.getByTestId('body-tab-hint');
  await expect(hint).toBeHidden();
  await box.locator('.view-lines').click();
  const mac = await page.evaluate(() => /^Mac/.test(navigator.platform));
  await expect(hint).toHaveText(`Tab indents here. ${mac ? '⌃⇧M' : 'Ctrl+M'} switches it to move to the next field.`);
  await page.keyboard.press(mac ? 'Control+Shift+M' : 'Control+M');
  await page.keyboard.press('Tab');
  await expect.poll(() => box.evaluate((el) => el.contains(document.activeElement))).toBe(false);
  await expect(hint).toBeHidden();
});

test.describe('[URL-CHECK] address warning on Send, after the pre-request scripts', () => {
  test('nothing is checked while typing; Send names and underlines an invalid host, a missing scheme is a hint, ws:// is not an http address; Send still goes', async ({ page }) => {
    await mockServer(page);
    await scene(page, { url: 'https://mock.test/ok' });
    const url = page.getByTestId('request-url-input');
    const sendBtn = page.getByTestId('request-send-btn');
    const warning = page.getByTestId('url-warning');
    const text = page.getByTestId('url-warning-text');
    await expect(warning).toHaveCount(0);

    await url.fill('https://ggdgyd.com[]/users');
    await url.blur();
    await page.waitForTimeout(600);
    await expect(warning).toHaveCount(0);
    // The user may know better: Send is not blocked, the transport reports the failure.
    await sendBtn.click();
    await expect(text).toHaveText('This is not a valid address: https://ggdgyd.com[]/users.');
    await expect(warning).toHaveAttribute('data-kind', 'invalid');
    await expect(page.getByTestId('url-bad-part')).toHaveText('ggdgyd.com[]');
    await expect(page.getByTestId('url-bar')).toHaveClass(/border-danger/);
    await expect(page.getByTestId('request-url-input')).toHaveAttribute('aria-describedby', /url-warning-/);
    await expect(page.getByTestId('response-status')).toBeVisible({ timeout: 20000 });
    // Editing the address clears the old warning until the next Send.
    await url.fill('ws://localhost:8080');
    await expect(warning).toHaveCount(0);
    await sendBtn.click();
    await expect(text).toHaveText('Only http:// and https:// addresses can be sent.');
    await expect(page.getByTestId('url-bad-part')).toHaveText('ws:');

    await url.fill('https://mock.test/fine');
    await sendBtn.click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    await expect(warning).toHaveCount(0);

    // Last: http://mock.test is not routed, so this Send does not end.
    await url.fill('mock.test/x');
    await sendBtn.click();
    await expect(text).toHaveText('No http:// or https:// at the start. It will be sent as http://mock.test/x.');
    await expect(page.getByTestId('url-bar')).toHaveClass(/border-warning/);
  });

  test('an undefined {{variable}} is named with the environment on Send; a bad port shows the address as really sent', async ({ page }) => {
    await mockServer(page);
    await scene(page, { url: '{{apiHost}}/users' }, [envVar('baseUrl', 'https://mock.test')]);
    const warning = page.getByTestId('url-warning');
    await expect(warning).toHaveCount(0);
    const url = page.getByTestId('request-url-input');
    await url.fill('{{nowhere}}/users');
    await page.getByTestId('request-send-btn').click();
    const dialog = page.getByRole('dialog');
    if (await dialog.getByRole('button', { name: /send without it/i }).isVisible({ timeout: 3000 }).catch(() => false)) await dialog.getByRole('button', { name: /send without it/i }).click();
    await expect(warning).toContainText('{{nowhere}} is not defined in EnvA or Global.');
    await expect(page.getByTestId('url-undefined-var')).toHaveText('{{nowhere}}');
    await url.fill('{{baseUrl}}:99999/users');
    await page.getByTestId('request-send-btn').click();
    await expect(warning).toContainText('This is not a valid address: https://mock.test:99999/users.');
    await page.getByTestId('url-warning-text').hover();
    await expect(page.getByTestId('url-resolved')).toContainText('Resolved: https://mock.test:99999/users');
  });

  test('[URL-AFTER-SCRIPTS] a URL that the collection pre-request script completes is not flagged, before or after Send', async ({ page }) => {
    const seen = await mockServer(page);
    const { colId } = await scene(page, { url: '{{apiHost}}/users' });
    const put = await page.request.put(`/api/collections/${colId}`, { data: { preRequestScript: "pm.variables.set('apiHost', 'https://mock.test');" } });
    expect(put.ok(), await put.text()).toBeTruthy();
    // The open tab comes back after the reload, with the collection's new script loaded.
    await page.reload();
    const warning = page.getByTestId('url-warning');
    await expect(page.getByTestId('request-url-input')).toHaveValue('{{apiHost}}/users');
    await page.waitForTimeout(600);
    await expect(warning).toHaveCount(0);
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200', { timeout: 15000 });
    expect(seen.map((s) => s.url)).toContain('https://mock.test/users');
    await expect(warning).toHaveCount(0);
  });
});
