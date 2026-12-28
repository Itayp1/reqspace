import { test, expect, API_URL, registerApi } from '../fixtures';
import { request as pwRequest, type APIRequestContext, type Page } from '@playwright/test';
import { openNodeMenu, startNewRequest, registerUser, createCollectionUi, addViaMenu, treeNode, pickOption } from '../helpers';
import fs from 'fs';
import { scene, fileVar, envVar } from '../scene';

test.describe('runner controls: iterations, data files, stop, export', () => {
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

  /** Login rate limit (15/15min per IP) makes UI logins unusable here: reuse the API session cookie instead. */
  const sessions = new Map<string, any[]>();
  async function loginUi(page: Page, email: string) {
    const u = userByEmail.get(email)!;
    if (!sessions.has(email)) sessions.set(email, (await u.ctx.storageState()).cookies);
    await page.context().addCookies(sessions.get(email)!);
    // The server's CSRF check only accepts the Origin of the client port.
    await page.context().route('**/api/**', async (r) => {
      if (r.request().method() === 'GET') return r.fallback();
      // The page may close mid-flight; an unhandled rejection here fails the whole run outside any test.
      try { const res = await r.fetch({ headers: { ...r.request().headers(), origin: new URL(page.url()).origin } }); await r.fulfill({ response: res }); } catch { /* page closed */ }
    });
    await page.goto('/');
    await expect(page.getByTestId('workspace-select')).toBeVisible();
  }
  const userByEmail = new Map<string, any>();

  async function mkCollection(ctx: APIRequestContext, wsId: string, name: string, reqs: Array<Record<string, any>> = []) {
    const col = await (await ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name } })).json();
    const out: any[] = [];
    for (const r of reqs) {
      const res = await ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { method: 'GET', ...r } });
      expect(res.ok(), 'create request ' + (await res.text())).toBeTruthy();
      out.push(await res.json());
    }
    return { colId: idOf(col), reqs: out };
  }
  async function openRunner(page: Page, name: string) {
    await openNodeMenu(page, name);
    await page.getByTestId('action-menu-run-collection').click();
    await expect(page.getByTestId('collection-runner-modal')).toBeVisible();
  }
  async function loginAndOpenRunner(page: Page, email: string, colName: string) {
    await loginUi(page, email);
    await openRunner(page, colName);
  }
  test.describe('J — runner', () => {
    // R6-BLOCKED-ROW-CUT: a script call the workspace's Script hosts list blocks is shown in full on the row, with the remedy.
    test('[R6-BLOCKED-ROW-CUT] a row failed by a blocked script call shows the whole reason and where to allow the host', async ({ page }) => {
      const u = await newUser('blk');
      await mkCollection(u.ctx, u.wsId, 'BlkCol', [
        { name: 'Blocked', url: 'http://runner-test.local/b', testScript: "pm.sendRequest('http://127.0.0.1:3199/x', function (err) { pm.test('reaches the host', function () { pm.expect(err).to.be.undefined; }); });" }]);
      await page.route('http://runner-test.local/*', (r) => r.fulfill({ status: 200, body: 'ok' }));
      await loginAndOpenRunner(page, u.email, 'BlkCol');
      await page.getByTestId('collection-runner-run-btn').click();
      const modal = page.getByTestId('collection-runner-modal');
      await expect(modal).toContainText('Failed1');
      const reason = modal.getByTestId('runner-fail-reason');
      await expect(reason).toContainText("is not in this workspace's Script hosts list");
      await expect(reason).toHaveAttribute('title', /Add the host in Workspace settings > Script hosts/);
    });

    test('[J1.4] iterations field refuses negative, zero and huge values', async ({ page }) => {
      const u = await newUser('j14');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [{ name: 'A', url: 'http://runner-test.local/a' }]);
      await loginAndOpenRunner(page, u.email, 'RunCol');
      const it = page.getByTestId('collection-runner-iterations');
      const run = page.getByTestId('collection-runner-run-btn');
      for (const bad of ['-5', '0', '99999']) {
        await it.fill(bad);
        await expect(run, bad).toBeDisabled();
        await expect(page.getByTestId('collection-runner-iterations-error'), bad).toBeVisible();
      }
      await it.fill('2');
      await expect(run).toBeEnabled();
    });

    test('[RUNNER-PREP] the runner sends params and a JSON Content-Type, as Send does', async ({ page }) => {
      const u = await newUser('prep');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [{
        name: 'A', method: 'POST', url: 'http://runner-test.local/a',
        params: [{ key: 'q', value: 'x y', enabled: true }],
        body: { mode: 'raw', raw: '{"a":1 // note\n}' },
      }]);
      const sent: { url: string; type?: string; body: string | null }[] = [];
      await page.route('http://runner-test.local/**', async (r) => {
        if (r.request().method() !== 'OPTIONS') sent.push({ url: r.request().url(), type: r.request().headers()['content-type'], body: r.request().postData() });
        await r.fulfill({ status: 200, body: 'ok', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
      });
      await loginAndOpenRunner(page, u.email, 'RunCol');
      await page.getByTestId('collection-runner-run-btn').click();
      await expect.poll(() => sent.length).toBe(1);
      expect(sent[0]).toEqual({ url: 'http://runner-test.local/a?q=x%20y', type: 'application/json', body: '{"a":1 \n}' });
    });

    test('[J1.9] runner can run a subset of requests (checkboxes)', async ({ page }) => {
      const u = await newUser('j19');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [
        { name: 'A', url: 'http://runner-test.local/a' }, { name: 'B', url: 'http://runner-test.local/b' }]);
      const hits: string[] = [];
      await page.route('http://runner-test.local/*', async (r) => { hits.push(new URL(r.request().url()).pathname); await r.fulfill({ status: 200, body: 'ok' }); });
      await loginAndOpenRunner(page, u.email, 'RunCol');
      const boxes = page.getByTestId('collection-runner-select');
      await expect(boxes).toHaveCount(2);
      await boxes.nth(1).uncheck();
      await page.getByTestId('collection-runner-run-btn').click();
      await expect(page.getByTestId('collection-runner-row')).toHaveCount(1);
      await expect.poll(() => hits.length).toBe(1);
      expect(hits).toEqual(['/a']);
    });

    test('[J1.13] runner offers Export Results after a run, producing a JSON download', async ({ page }) => {
      const u = await newUser('j113');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [{ name: 'A', url: 'http://runner-test.local/a' }]);
      await page.route('http://runner-test.local/*', (r) => r.fulfill({ status: 200, body: 'ok' }));
      await loginAndOpenRunner(page, u.email, 'RunCol');
      await page.getByTestId('collection-runner-run-btn').click();
      const dl = page.waitForEvent('download');
      await page.getByTestId('collection-runner-export-btn').click();
      await page.getByRole('menuitem', { name: 'JSON' }).click();
      const file = await (await dl).path();
      const json = JSON.parse(fs.readFileSync(file!, 'utf8'));
      expect(json.results.length).toBe(1);
      expect(json.results[0].status).toBe(200);
    });

    test('[CLI-PANEL] the runner shows how to run the collection from the command line', async ({ page }) => {
      const u = await newUser('clipanel');
      await mkCollection(u.ctx, u.wsId, 'CliCol', [{ name: 'A', url: 'http://runner-test.local/a' }]);
      await loginAndOpenRunner(page, u.email, 'CliCol');
      const link = page.getByTestId('collection-runner-cli-btn');
      await expect(link).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByTestId('collection-runner-cli-chevron-closed')).toBeVisible(); // R5-RUN-CLI-TOGGLE
      await link.click();
      await expect(page.getByTestId('collection-runner-cli-chevron-open')).toBeVisible();
      const panel = page.getByTestId('collection-runner-cli-panel');
      // R5-RUN-NEWMAN-404: request A has no tests, so Newman would exit 0 for its 4xx/5xx.
      await expect(page.getByTestId('collection-runner-cli-untested')).toContainText('A');
      await expect(panel).toContainText('Run this collection without the browser');
      // R4-CI-FLAGS: the command follows the runner's settings (no environment selected here).
      const command = page.getByTestId('collection-runner-cli-command');
      await expect(command).toContainText('reqspace run CliCol.reqSpace_collection.json --reporter junit --out results.xml');
      await page.getByTestId('collection-runner-bail').check();
      await page.getByTestId('collection-runner-iterations').fill('3');
      await expect(command).toContainText('reqspace run CliCol.reqSpace_collection.json -n 3 --bail --reporter junit --out results.xml');
      // NEWMAN: Newman first, built from the same settings; nothing here is reqSpace-only.
      await expect(page.getByTestId('collection-runner-cli-newman')).toHaveText('npx newman run CliCol.reqSpace_collection.json -n 3 --bail -r cli,junit --reporter-junit-export results.xml');
      await expect(page.getByTestId('collection-runner-cli-gaps')).toHaveCount(0);
      await expect(panel.getByRole('button', { name: 'Export environment' })).toBeDisabled();
      const dl = page.waitForEvent('download');
      await panel.getByRole('button', { name: 'Export collection' }).click();
      const file = fs.readFileSync((await (await dl).path())!, 'utf8');
      expect(JSON.parse(file).info.name).toBe('CliCol');
      await link.click();
      await expect(panel).toBeHidden();
    });

    test('[REPORT-EXPORT] results export as HTML and JUnit XML, with test results and escaped names', async ({ page }) => {
      const u = await newUser('report');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [
        { name: '<img src=x>', url: 'http://runner-test.local/a', testScript: "pm.test('is teapot', () => pm.response.to.have.status(418));" }]);
      await page.route('http://runner-test.local/*', (r) => r.fulfill({ status: 200, body: 'ok' }));
      await loginAndOpenRunner(page, u.email, 'RunCol');
      await page.getByTestId('collection-runner-run-btn').click();
      const download = async (item: RegExp) => {
        await page.getByTestId('collection-runner-export-btn').click();
        const dl = page.waitForEvent('download');
        await page.getByRole('menuitem', { name: item }).click();
        const d = await dl;
        return { name: d.suggestedFilename(), text: fs.readFileSync((await d.path())!, 'utf8') };
      };
      const html = await download(/HTML report/);
      expect(html.name).toBe('RunCol-run-report.html');
      expect(html.text).toContain('&lt;img src=x&gt;');
      expect(html.text).not.toContain('<img');
      const junit = await download(/JUnit XML/);
      expect(junit.name).toBe('RunCol-run-junit.xml');
      expect(junit.text).toContain('<testcase name="is teapot"');
      expect(junit.text).toContain('<failure message=');
      // Escape closes the menu only, not the runner.
      await page.getByTestId('collection-runner-export-btn').click();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toBeHidden();
      await expect(page.getByTestId('collection-runner-modal')).toBeVisible();
    });

    test('[BUG-4] after setNextRequest each result stays on its own request row', async ({ page }) => {
      const u = await newUser('bug4');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [
        { name: 'ReqA', url: 'http://runner-test.local/a', testScript: "reqSpace.setNextRequest('ReqC');" },
        { name: 'ReqB', url: 'http://runner-test.local/b' },
        { name: 'ReqC', url: 'http://runner-test.local/c' }]);
      await page.route('http://runner-test.local/*', (r) => r.fulfill({ status: r.request().url().endsWith('/c') ? 201 : 200, body: 'ok' }));
      await loginAndOpenRunner(page, u.email, 'RunCol');
      await page.getByTestId('collection-runner-iterations').fill('2');
      await page.getByTestId('collection-runner-run-btn').click();
      const rows = page.getByTestId('collection-runner-row');
      await expect(rows).toHaveCount(6);
      await expect(page.getByTestId('collection-runner-export-btn')).toBeVisible();
      await expect(rows.nth(5)).toContainText('201');
      for (const i of [2, 5]) await expect(rows.nth(i)).toContainText('201');
      for (const i of [1, 4]) await expect(rows.nth(i)).not.toContainText(/20[01]/);
    });

    test('[J2.1] with 3 iterations the runner lists a row per iteration', async ({ page }) => {
      const u = await newUser('j21');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [{ name: 'A', url: 'http://runner-test.local/a' }]);
      await page.route('http://runner-test.local/*', (r) => r.fulfill({ status: 200, body: 'ok' }));
      await loginAndOpenRunner(page, u.email, 'RunCol');
      await page.getByTestId('collection-runner-iterations').fill('3');
      await page.getByTestId('collection-runner-run-btn').click();
      const rows = page.getByTestId('collection-runner-row');
      await expect(rows).toHaveCount(3);
      await expect(rows.nth(2)).toContainText('200');
      await expect(rows.nth(2)).toContainText('iteration 3');
    });

    test('[J2.2] CSV data file with quoted commas and CRLF is parsed correctly', async ({ page }) => {
      const u = await newUser('j22');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [{ name: 'A', url: 'http://runner-test.local/echo?n={{name}}&c={{city}}' }]);
      const seen: string[] = [];
      await page.route('http://runner-test.local/*', async (r) => { seen.push(new URL(r.request().url()).search); await r.fulfill({ status: 200, body: 'ok' }); });
      await loginAndOpenRunner(page, u.email, 'RunCol');
      await page.getByTestId('collection-runner-data-file').setInputFiles({
        name: 'd.csv', mimeType: 'text/csv', buffer: Buffer.from('name,city\r\n"Doe, John",Paris\r\nAnn,Rome\r\n'),
      });
      await expect(page.getByTestId('collection-runner-iterations')).toHaveValue('2');
      await page.getByTestId('collection-runner-run-btn').click();
      await expect.poll(() => seen.length).toBe(2);
      expect(decodeURIComponent(seen[0].replace(/\+/g, ' '))).toBe('?n=Doe, John&c=Paris');
      expect(seen[1]).toBe('?n=Ann&c=Rome');
    });

    test('[J2.4] a broken data file shows an error to the user', async ({ page }) => {
      const u = await newUser('j24');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [{ name: 'A', url: 'http://runner-test.local/a' }]);
      await loginAndOpenRunner(page, u.email, 'RunCol');
      await page.getByTestId('collection-runner-data-file').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{not json') });
      await expect(page.getByTestId('collection-runner-data-file-error')).toBeVisible();
      // R6-RUN-BAD-DATAFILE: the file is named, Run waits until it is removed.
      await expect(page.getByTestId('collection-runner-data-file-error')).toHaveText('bad.json could not be read: not valid JSON. Remove it or choose another file.');
      await expect(page.getByTestId('collection-runner-run-btn')).toBeDisabled();
      await page.getByTestId('collection-runner-clear-data-file').click();
      await expect(page.getByTestId('collection-runner-run-btn')).toBeEnabled();
    });

    test('[J2.6] a loaded data file can be removed without reopening the modal', async ({ page }) => {
      const u = await newUser('j26');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [{ name: 'A', url: 'http://runner-test.local/a' }]);
      await loginAndOpenRunner(page, u.email, 'RunCol');
      await page.getByTestId('collection-runner-iterations').fill('1');
      await page.getByTestId('collection-runner-data-file').setInputFiles({ name: 'd.json', mimeType: 'application/json', buffer: Buffer.from('[{"a":1},{"a":2}]') });
      await expect(page.getByTestId('collection-runner-iterations')).toHaveValue('2');
      // R5-RUN-DATA-ITERATIONS: the change is said, and iterations beyond the rows are warned about.
      await expect(page.getByTestId('collection-runner-iterations-note')).toHaveText('Iterations set to 2, the rows of d.json');
      await page.getByTestId('collection-runner-iterations').fill('4');
      await expect(page.getByTestId('collection-runner-iterations-nodata')).toHaveText('Iterations 3-4 have no data row');
      await page.getByTestId('collection-runner-clear-data-file').click();
      await expect(page.getByTestId('collection-runner-clear-data-file')).toHaveCount(0);
      await expect(page.getByTestId('collection-runner-iterations')).toHaveValue('1');
    });

    test('[J3.1] Stop aborts the in-flight request immediately', async ({ page }) => {
      const u = await newUser('j31');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [{ name: 'Slow', url: 'http://runner-test.local/slow' }]);
      await page.route('http://runner-test.local/*', async (r) => { await new Promise((res) => setTimeout(res, 15000)); await r.fulfill({ status: 200, body: 'late' }).catch(() => {}); });
      await loginAndOpenRunner(page, u.email, 'RunCol');
      await page.getByTestId('collection-runner-run-btn').click();
      await page.getByTestId('collection-runner-stop-btn').click();
      await expect(page.getByTestId('collection-runner-run-btn')).toBeVisible({ timeout: 2000 });
    });

    test('[UX-K1] closing mid-run asks first; Stop and close ends the run and keeps its results', async ({ page }) => {
      const u = await newUser('k1');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [{ name: 'A', url: 'http://runner-test.local/a' }, { name: 'B', url: 'http://runner-test.local/b' }]);
      const hits: string[] = [];
      await page.route('http://runner-test.local/*', (r) => { hits.push(new URL(r.request().url()).pathname); return r.fulfill({ status: 200, body: 'ok' }); });
      await loginAndOpenRunner(page, u.email, 'RunCol');
      await page.getByTestId('collection-runner-delay').fill('8000');
      await page.getByTestId('collection-runner-run-btn').click();
      await expect(page.getByTestId('collection-runner-row').first()).toContainText('200');

      const ask = page.getByRole('alertdialog');
      await page.keyboard.press('Escape');
      await expect(ask).toContainText('Stop the run and close?');
      await ask.getByRole('button', { name: 'Keep running' }).click();
      await page.mouse.click(5, 5); // the backdrop asks too
      await ask.getByRole('button', { name: 'Keep running' }).click();
      await expect(page.getByTestId('collection-runner-stop-btn')).toBeVisible();

      await page.getByTestId('collection-runner-close-btn').click();
      await ask.getByRole('button', { name: 'Stop and close' }).click();
      await expect(page.getByTestId('collection-runner-modal')).toHaveCount(0);
      await openRunner(page, 'RunCol');
      await expect(page.getByTestId('collection-runner-row').nth(1)).toContainText('Not run (stopped)');
      expect(hits).toEqual(['/a']);
    });

    test('[EXPLORE-R3-RUNENV] the runner\'s environment applies to the run only; the app keeps its own', async ({ page }) => {
      const hits: string[] = [];
      await page.route('https://mock.test/**', (r) => { hits.push(new URL(r.request().url()).pathname); return r.fulfill({ status: 200, body: 'ok' }); });
      const { wsId } = await scene(page, { url: 'https://mock.test/{{seg}}' }, [envVar('seg', 'a')]);
      await page.request.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'EnvB', variables: [envVar('seg', 'b')] } });
      await page.reload();
      await expect(page.getByTestId('workspace-select')).toBeVisible();
      await pickOption(page, 'env-select', 'EnvA');
      const appEnv = await page.getByTestId('env-select').getAttribute('data-value');
      expect(appEnv).toBeTruthy();
      await openRunner(page, 'Col');
      await page.getByTestId('collection-runner-modal').getByLabel('Environment').selectOption({ label: 'EnvB' });
      await page.getByTestId('collection-runner-run-btn').click();
      await expect(page.getByTestId('collection-runner-row').first()).toContainText('200');
      expect(hits).toEqual(['/b']);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('collection-runner-modal')).toHaveCount(0);
      await expect(page.getByTestId('env-select')).toHaveAttribute('data-value', appEnv!);
    });

    test('[J3.2] Stop interrupts the delay between requests immediately', async ({ page }) => {
      const u = await newUser('j32');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [{ name: 'A', url: 'http://runner-test.local/a' }, { name: 'B', url: 'http://runner-test.local/b' }]);
      await page.route('http://runner-test.local/*', (r) => r.fulfill({ status: 200, body: 'ok' }));
      await loginAndOpenRunner(page, u.email, 'RunCol');
      await page.locator('input[type="number"]').first().fill('8000');
      await page.getByTestId('collection-runner-run-btn').click();
      await expect(page.getByTestId('collection-runner-row').first()).toContainText('200');
      await page.getByTestId('collection-runner-stop-btn').click();
      await expect(page.getByTestId('collection-runner-run-btn')).toBeVisible({ timeout: 2000 });
      // EXPLORE-R3-STOPPED: the row the stop skipped says so, not "Pending".
      await expect(page.getByTestId('collection-runner-row').nth(1)).toContainText('Not run (stopped)');
      await expect(page.getByTestId('collection-runner-modal').getByText('Pending')).toHaveCount(0);
    });

    test('[EXPLORE-R3-DELAY] the delay field refuses negative and non-whole values, like Iterations', async ({ page }) => {
      const u = await newUser('r3d');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [{ name: 'A', url: 'http://runner-test.local/a' }]);
      await loginAndOpenRunner(page, u.email, 'RunCol');
      const delay = page.getByTestId('collection-runner-delay');
      const run = page.getByTestId('collection-runner-run-btn');
      for (const bad of ['-5', '1.5', '']) {
        await delay.fill(bad);
        await expect(run, bad).toBeDisabled();
        await expect(page.getByTestId('collection-runner-delay-error'), bad).toBeVisible();
      }
      await delay.fill('0');
      await expect(run).toBeEnabled();
      await expect(page.getByTestId('collection-runner-delay-error')).toHaveCount(0);
    });

    test('[RUNNER-BAIL] Stop on first failure ends the run at the first failed request', async ({ page }) => {
      const u = await newUser('bail');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [
        { name: 'A', url: 'http://runner-test.local/a' }, { name: 'B', url: 'http://runner-test.local/b' }, { name: 'C', url: 'http://runner-test.local/c' }]);
      const hits: string[] = [];
      await page.route('http://runner-test.local/*', async (r) => {
        const path = new URL(r.request().url()).pathname;
        hits.push(path);
        await r.fulfill({ status: path === '/b' ? 401 : 200, body: 'ok' });
      });
      await loginAndOpenRunner(page, u.email, 'RunCol');
      const bail = page.getByTestId('collection-runner-bail');
      await expect(bail).not.toBeChecked();
      await bail.check();
      await page.getByTestId('collection-runner-run-btn').click();
      const rows = page.getByTestId('collection-runner-row');
      await expect(rows.nth(1)).toContainText('401');
      await expect(page.getByTestId('collection-runner-run-btn')).toBeVisible();
      await expect(rows.nth(2)).toContainText('Not run (stopped)');
      expect(hits).toEqual(['/a', '/b']);
      // Off again: the whole collection runs.
      await page.getByTestId('collection-runner-reset-btn').click();
      await bail.uncheck();
      await page.getByTestId('collection-runner-run-btn').click();
      await expect(rows.nth(2)).toContainText('200');
      expect(hits).toEqual(['/a', '/b', '/a', '/b', '/c']);
    });

    test('[RUNNER-RERUN] Rerun failed runs only the failed rows, with their data row, and keeps the passed results', async ({ page }) => {
      const u = await newUser('rerun');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [
        { name: 'A', url: 'http://runner-test.local/a?n={{n}}' }, { name: 'B', url: 'http://runner-test.local/b?n={{n}}' }]);
      const hits: string[] = [];
      let failedOnce = false;
      await page.route('http://runner-test.local/*', async (r) => {
        const url = new URL(r.request().url());
        hits.push(url.pathname + url.search);
        const fail = url.pathname === '/b' && url.search === '?n=2' && !failedOnce;
        if (fail) failedOnce = true;
        await r.fulfill({ status: fail ? 401 : 200, body: 'ok' });
      });
      await loginAndOpenRunner(page, u.email, 'RunCol');
      await page.getByTestId('collection-runner-data-file').setInputFiles({ name: 'd.json', mimeType: 'application/json', buffer: Buffer.from('[{"n":1},{"n":2}]') });
      await page.getByTestId('collection-runner-run-btn').click();
      const rows = page.getByTestId('collection-runner-row');
      await expect(rows.nth(3)).toContainText('401');
      await expect(page.getByTestId('runner-failed')).toContainText('1');
      await page.getByTestId('collection-runner-rerun-failed-btn').click();
      await expect(rows.nth(3)).toContainText('200');
      await expect(page.getByTestId('runner-passed')).toContainText('4');
      await expect(page.getByTestId('runner-failed')).toContainText('0');
      expect(hits).toEqual(['/a?n=1', '/b?n=1', '/a?n=2', '/b?n=2', '/b?n=2']);
      await expect(rows).toHaveCount(4);
      for (const i of [0, 1, 2]) await expect(rows.nth(i)).toContainText('200');
      await expect(page.getByTestId('collection-runner-rerun-failed-btn')).toHaveCount(0);
      await expect(page.getByTestId('collection-runner-summary')).toHaveText('Reran 1 failed: 1 passed, 0 failed');
    });

    test('[R5-RUN-RESULTS-CLOSE] closing and reopening the runner keeps the last results and Rerun failed', async ({ page }) => {
      const u = await newUser('r5close');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [{ name: 'Gone', url: 'http://runner-test.local/gone' }]);
      await page.route('http://runner-test.local/*', (r) => r.fulfill({ status: 500, body: 'no' }));
      await loginAndOpenRunner(page, u.email, 'RunCol');
      await page.getByTestId('collection-runner-run-btn').click();
      await expect(page.getByTestId('collection-runner-rerun-failed-btn')).toBeVisible();
      await page.getByTestId('collection-runner-modal').getByLabel('Close').click();
      await expect(page.getByTestId('collection-runner-modal')).toHaveCount(0);
      await openRunner(page, 'RunCol');
      await expect(page.getByTestId('collection-runner-rerun-failed-btn')).toBeVisible();
      await expect(page.getByTestId('collection-runner-modal').getByText('Gone').first()).toBeVisible();
      // R6-RUN-RERUN-SETUP: the form is back on the setup of those results, and a line says what it was.
      await expect(page.getByTestId('collection-runner-last-setup')).toHaveText('Last run: 1 iteration');
      await expect(page.getByTestId('collection-runner-iterations')).toHaveValue('1');
      // R6-RUN-COPY: plural and the Failed count colour.
      await expect(page.getByTestId('collection-runner-modal')).toContainText('1 request in collection');
    });

    test('[R4-RERUN-PENDING] after a stop, Rerun failed keeps "Not run (stopped)" on the rows that never ran and says what happened', async ({ page }) => {
      const u = await newUser('rerunstop');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [
        { name: 'A', url: 'http://runner-test.local/a' }, { name: 'B', url: 'http://runner-test.local/b' }, { name: 'C', url: 'http://runner-test.local/c' }]);
      const hits: string[] = [];
      let failB = true;
      await page.route('http://runner-test.local/*', async (r) => {
        const path = new URL(r.request().url()).pathname;
        hits.push(path);
        await r.fulfill({ status: path === '/b' && failB ? 401 : 200, body: 'ok' });
      });
      await loginAndOpenRunner(page, u.email, 'RunCol');
      await page.getByTestId('collection-runner-bail').check();
      await page.getByTestId('collection-runner-run-btn').click();
      const rows = page.getByTestId('collection-runner-row');
      await expect(rows.nth(2)).toContainText('Not run (stopped)');
      await expect(page.getByTestId('collection-runner-summary')).toHaveText('Stopped after 2 of 3 · 1 not run');
      failB = false;
      await page.getByTestId('collection-runner-rerun-failed-btn').click();
      await expect(rows.nth(1)).toContainText('200');
      await expect(rows.nth(2)).toContainText('Not run (stopped)');
      await expect(page.getByTestId('collection-runner-summary')).toHaveText('Stopped after 2 of 3 · 1 not run · Reran 1 failed: 1 passed, 0 failed');
      expect(hits).toEqual(['/a', '/b', '/b']);
    });

    test('[RUNNER-DETAILS] a result row opens what was sent and received: resolved URL, headers, pretty body, tests', async ({ page }) => {
      const u = await newUser('details');
      await mkCollection(u.ctx, u.wsId, 'RunCol', [
        { name: 'Pet', url: 'http://runner-test.local/pets/{{id}}', headers: [{ key: 'X-Req', value: 'id-{{id}}', enabled: true }],
          testScript: "pm.test('is 201', () => pm.response.to.have.status(201));" },
        { name: 'Big', url: 'http://runner-test.local/big' }]);
      await page.route('http://runner-test.local/**', (r) => r.request().url().endsWith('/big')
        ? r.fulfill({ status: 200, body: 'x'.repeat(300 * 1024), headers: { 'content-type': 'text/plain' } })
        : r.fulfill({ status: 200, body: '{"name":"Rex","tags":["a"]}', headers: { 'content-type': 'application/json', 'x-resp': 'yes', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-resp' } }));
      await loginAndOpenRunner(page, u.email, 'RunCol');
      await page.getByTestId('collection-runner-data-file').setInputFiles({ name: 'd.json', mimeType: 'application/json', buffer: Buffer.from('[{"id":7}]') });
      await page.getByTestId('collection-runner-run-btn').click();
      const rows = page.getByTestId('collection-runner-row');
      await expect(rows.nth(1)).toContainText('200');
      await expect(page.getByTestId('collection-runner-row-details')).toHaveCount(0);
      await rows.nth(0).click();
      const details = page.getByTestId('collection-runner-row-details');
      await expect(details).toHaveCount(1);
      await expect(details.getByTestId('runner-details-url')).toHaveText('GET http://runner-test.local/pets/7');
      await expect(details.getByTestId('runner-details-request-headers')).toContainText('X-Req');
      await expect(details.getByTestId('runner-details-request-headers')).toContainText('id-7');
      await expect(details.getByTestId('runner-details-response-headers')).toContainText('x-resp');
      await expect(details.getByTestId('runner-details-body')).toContainText('"name": "Rex"');
      await expect(details.getByTestId('runner-details-tests')).toContainText('is 201');
      await expect(details.getByTestId('runner-details-tests')).toContainText(/expected|201/);
      // Closes again; the large body is kept only up to a cap.
      await rows.nth(0).click();
      await expect(details).toHaveCount(0);
      await rows.nth(1).click();
      await expect(details.getByTestId('runner-details-truncated')).toHaveText('Truncated: showing 256 KB of 300.0 KB');
      // Reports keep only the saved URL: what was sent is not exported.
      const dl = page.waitForEvent('download');
      await page.getByTestId('collection-runner-export-btn').click();
      await page.getByRole('menuitem', { name: 'JSON' }).click();
      const text = fs.readFileSync((await (await dl).path())!, 'utf8');
      expect(text).toContain('{{id}}');
      expect(text).not.toContain('id-7');
    });
  });

});

test.describe("runner-iterations", () => {
test.describe('Collection Runner', () => {
  test('Each runner iteration substitutes its data-file row into the request', async ({ page }) => {
    await registerUser(page, 'runner_json', 'Test User');

    const newBtn = page.getByTestId('new-collection-empty-btn');
    if (await newBtn.isVisible().catch(() => false)) { await newBtn.click(); }
    else { await page.getByTestId('new-collection-btn').click(); }
    await page.getByTestId('prompt-input').fill('Test Collection Runner JSON');
    await page.getByTestId('prompt-input').press('Enter');
    const colNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Test Collection Runner JSON') });
    await expect(colNode).toBeVisible();

    // Create the request (custom in-app modal, not a native dialog), then
    // open it to set its URL — the "New request" prompt only asks for a name.
    await colNode.hover();
    await startNewRequest(page, colNode);
    await page.getByTestId('prompt-input').fill('Echo Request');
    await page.getByTestId('prompt-input').press('Enter');
    await page.getByTestId('node-Echo Request').click();
    await page.getByTestId('request-url-input').fill('http://runner-test.local/echo?val={{var}}');
    await page.getByTestId('request-save-btn').click();

    const interceptedVals: string[] = [];
    await page.route('http://runner-test.local/echo*', async route => {
      const url = new URL(route.request().url());
      interceptedVals.push(url.searchParams.get('val') || '');
      await route.fulfill({ status: 200, body: 'ok' });
    });

    await colNode.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-run-collection').click();
    await expect(page.getByTestId('collection-runner-modal')).toBeVisible();

    const iterInput = page.locator('input[type="number"]').nth(1);
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: 'data.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify([{ "var": "apple" }, { "var": "banana" }, { "var": "cherry" }]))
    });

    await expect(iterInput).toHaveValue('3');
    await page.getByTestId('collection-runner-run-btn').click();

    await expect.poll(() => interceptedVals.length).toBe(3);
    expect(interceptedVals).toEqual(['apple', 'banana', 'cherry']);
  });

  test('CSV data file drives iterations identically to JSON', async ({ page }) => {
    await registerUser(page, 'runner_csv', 'Test User');

    const newBtn = page.getByTestId('new-collection-empty-btn');
    if (await newBtn.isVisible().catch(() => false)) { await newBtn.click(); }
    else { await page.getByTestId('new-collection-btn').click(); }
    await page.getByTestId('prompt-input').fill('Test Collection Runner CSV');
    await page.getByTestId('prompt-input').press('Enter');
    const colNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Test Collection Runner CSV') });
    await expect(colNode).toBeVisible();

    await colNode.hover();
    await startNewRequest(page, colNode);
    await page.getByTestId('prompt-input').fill('Echo Request');
    await page.getByTestId('prompt-input').press('Enter');
    await page.getByTestId('node-Echo Request').click();
    await page.getByTestId('request-url-input').fill('http://runner-test.local/echo?val={{var}}');
    await page.getByTestId('request-save-btn').click();

    const interceptedVals: string[] = [];
    await page.route('http://runner-test.local/echo*', async route => {
      const url = new URL(route.request().url());
      interceptedVals.push(url.searchParams.get('val') || '');
      await route.fulfill({ status: 200, body: 'ok' });
    });

    await colNode.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-run-collection').click();
    await expect(page.getByTestId('collection-runner-modal')).toBeVisible();

    const iterInput = page.locator('input[type="number"]').nth(1);
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: 'data.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('var\ndog\ncat\nbird')
    });

    await expect(iterInput).toHaveValue('3');
    await page.getByTestId('collection-runner-run-btn').click();

    await expect.poll(() => interceptedVals.length).toBe(3);
    expect(interceptedVals).toEqual(['dog', 'cat', 'bird']);
  });

  test('Stop mid-run actually halts remaining iterations', async ({ page }) => {
    await registerUser(page, 'runner_stop', 'Test User');

    const newBtn = page.getByTestId('new-collection-empty-btn');
    if (await newBtn.isVisible().catch(() => false)) { await newBtn.click(); }
    else { await page.getByTestId('new-collection-btn').click(); }
    await page.getByTestId('prompt-input').fill('Test Collection Runner Stop');
    await page.getByTestId('prompt-input').press('Enter');
    const colNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Test Collection Runner Stop') });
    await expect(colNode).toBeVisible();

    await colNode.hover();
    await startNewRequest(page, colNode);
    await page.getByTestId('prompt-input').fill('Slow Request');
    await page.getByTestId('prompt-input').press('Enter');
    await page.getByTestId('node-Slow Request').click();
    await page.getByTestId('request-url-input').fill('http://runner-test.local/slow');
    await page.getByTestId('request-save-btn').click();

    let callCount = 0;
    await page.route('http://runner-test.local/slow', async route => {
      callCount++;
      await new Promise(r => setTimeout(r, 1000));
      await route.fulfill({ status: 200, body: 'ok' });
    });

    await colNode.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-run-collection').click();
    await expect(page.getByTestId('collection-runner-modal')).toBeVisible();

    const iterInput = page.locator('input[type="number"]').nth(1);
    await iterInput.fill('5');
    await page.getByTestId('collection-runner-run-btn').click();

    const stopBtn = page.getByTestId('collection-runner-stop-btn');
    await expect(stopBtn).toBeVisible();
    // UX-K5: the run says where it is, and its inputs are locked.
    await expect(page.getByTestId('collection-runner-progress')).toHaveText(/Running \d of 5…/);
    await expect(page.getByTestId('collection-runner-delay')).toBeDisabled();
    await expect(page.getByTestId('collection-runner-iterations')).toBeDisabled();
    await stopBtn.click();

    await page.waitForTimeout(2000);
    expect(callCount).toBeLessThan(5);
  });
});


/**
 * Finding 93: the Runner's iteration data (CSV/JSON row) is documented to
 * override every other variable scope, but a profile variable of the same
 * name used to win over it.
 */
const ts = Date.now();
const ip = () => `10.${200 + Math.floor(Math.random() * 40)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

async function newUser() {
  const ctx: APIRequestContext = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
  const res = await registerApi(ctx, { name: 'Iter User', email: `iter_${ts}@example.com`, password: 'password123' });
  expect(res.status(), 'register').toBe(201);
  const wsList = await (await ctx.get('/api/workspaces')).json();
  const ws = wsList.find((w: any) => w.isPersonal) ?? wsList[0];
  return { ctx, wsId: (ws.id ?? ws._id) as string };
}

async function loginWithCookies(page: Page, ctx: APIRequestContext) {
  await page.context().addCookies((await ctx.storageState()).cookies);
  // The server's CSRF check only accepts the Origin of the client port.
  await page.context().route('**/api/**', async (r) => {
    if (r.request().method() === 'GET') return r.fallback();
    try { const res = await r.fetch({ headers: { ...r.request().headers(), origin: new URL(page.url()).origin } }); await r.fulfill({ response: res }); } catch { /* page closed */ }
  });
  await page.goto('/');
  await expect(page.getByTestId('workspace-select')).toBeVisible();
}

test('iteration data wins over a profile variable of the same name', async ({ page }) => {
  const { ctx, wsId } = await newUser();
  const profile = await ctx.put('/api/user-profile-variables', { data: { variables: [{ key: 'name', value: 'from-profile', enabled: true }] } });
  expect(profile.ok(), await profile.text()).toBeTruthy();

  const col = await (await ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'IterCol' } })).json();
  const reqRes = await ctx.post(`/api/collections/${col.id ?? col._id}/requests`, {
    data: { method: 'GET', name: 'A', url: 'http://runner-test.local/echo?n={{name}}' },
  });
  expect(reqRes.ok(), await reqRes.text()).toBeTruthy();

  const seen: string[] = [];
  await page.route('http://runner-test.local/*', async (r) => {
    seen.push(new URL(r.request().url()).search);
    await r.fulfill({ status: 200, body: 'ok' });
  });

  await loginWithCookies(page, ctx);
  await openNodeMenu(page, 'IterCol');
  await page.getByTestId('action-menu-run-collection').click();
  await expect(page.getByTestId('collection-runner-modal')).toBeVisible();
  await page.getByTestId('collection-runner-data-file').setInputFiles({
    name: 'd.csv', mimeType: 'text/csv', buffer: Buffer.from('name\nfrom-csv\n'),
  });
  await page.getByTestId('collection-runner-run-btn').click();

  await expect.poll(() => seen.length).toBe(1);
  expect(seen[0]).toBe('?n=from-csv');
});

test('runner asks to create variables that have no record, then runs; a second run does not ask', async ({ page }) => {
  await registerUser(page, 'mvr');
  await page.route('https://mv.example.test/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
  await createCollectionUi(page, 'MV Col');
  await addViaMenu(page, 'MV Col', 'new-request', 'One');
  await treeNode(page, 'One').click();
  await page.getByTestId('request-url-input').fill('https://mv.example.test/{{segment}}');
  await page.getByTestId('request-save-btn').click();
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);

  await openNodeMenu(page, 'MV Col');
  await page.getByTestId('action-menu-run-collection').click();
  await page.getByTestId('collection-runner-run-btn').click();

  const dialog = page.getByTestId('missing-vars-dialog');
  await expect(dialog).toContainText('segment');
  await page.getByTestId('mv-value-segment').fill('abc');
  await page.getByTestId('mv-save-send').click();
  await expect(page.getByText('Saved and run', { exact: true })).toBeVisible(); // not "Saved and sent" (UX-H5)
  await expect(dialog).toHaveCount(0);
  const runner = page.getByTestId('collection-runner-modal');
  await expect(runner).toContainText('Passed1');

  // The variable now exists, so the next run starts straight away.
  await page.getByTestId('collection-runner-run-btn').click();
  await expect(runner).toContainText('Passed1');
  await expect(dialog).toHaveCount(0);
});

/**
 * The runner wrote each result into the *next* row (stale loop index), so the
 * last request never got a result and its row stayed "Pending".
 */
test.describe('Runner, empty URL, code snippets', () => {
  test.beforeEach(async ({ page }) => {
    await registerUser(page, 'rcu');
    await page.route('https://rcu.example.test/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
  });

  test('every runner row gets its own result, and a request with no URL fails instead of passing', async ({ page }) => {
    await createCollectionUi(page, 'Run Col');
    for (const n of ['One', 'Two', 'Three']) await addViaMenu(page, 'Run Col', 'new-request', n);
    for (const n of ['One', 'Two']) {
      await treeNode(page, n).click();
      await page.getByTestId('request-url-input').fill(`https://rcu.example.test/${n}`);
      await page.getByTestId('request-save-btn').click();
      await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
    }
    await openNodeMenu(page, 'Run Col');
    await page.getByTestId('action-menu-run-collection').click();
    await expect(page.getByTestId('collection-runner-modal')).toContainText('3 requests in collection');
    await page.getByTestId('collection-runner-run-btn').click();
    const modal = page.getByTestId('collection-runner-modal');
    await expect(modal).toContainText('3 / 3');
    await expect(modal).toContainText('Passed2');
    await expect(modal).toContainText('Failed1');
    await expect(modal.getByText('Pending')).toHaveCount(0);
    // EXPLORE-R3-RUNLABEL: a request with no URL never left the app: it is an invalid request, not "No response".
    await expect(modal.getByTestId('runner-no-response')).toHaveText('Invalid request');
  });

  // EXPLORE-R2-RUN2: a request that got no answer (host down) showed as "500 · 0 ms", like a server error.
  test('a request that got no answer shows No response with the reason, not a made-up 500', async ({ page }) => {
    await page.route('https://rcu.example.test/down', (route) => route.abort('connectionrefused'));
    await createCollectionUi(page, 'Down Col');
    await addViaMenu(page, 'Down Col', 'new-request', 'Down');
    await treeNode(page, 'Down').click();
    await page.getByTestId('request-url-input').fill('https://rcu.example.test/down');
    await page.getByTestId('request-save-btn').click();
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
    await openNodeMenu(page, 'Down Col');
    await page.getByTestId('action-menu-run-collection').click();
    await page.getByTestId('collection-runner-run-btn').click();
    const modal = page.getByTestId('collection-runner-modal');
    await expect(modal).toContainText('1 / 1');
    await expect(modal).toContainText('Failed1');
    const row = modal.getByTestId('runner-no-response');
    await expect(row).toHaveText('No response');
    await expect(row).toHaveAttribute('title', /.+/);
    await expect(modal).not.toContainText('500');
    // EXPLORE-R2-RUN-WHY: the row says why without opening the request.
    await expect(modal.getByTestId('runner-fail-reason')).toHaveText(/.+/);
    // R5-RUN-FAILED-FETCH: a dead host is named, not just "Failed to fetch".
    await expect(modal.getByTestId('runner-fail-reason')).toHaveText('Could not connect to rcu.example.test');
  });

});
});

test.describe("runner-modal", () => {
test.describe('Collection Runner', () => {
  test('should open CollectionRunnerModal, configure and run', async ({ page }) => {
    // Register unique user
    await registerUser(page, 'runner', 'Test User');

    // Create a new collection
    const newBtn = page.getByTestId('new-collection-empty-btn');
    if (await newBtn.isVisible().catch(() => false)) {
      await newBtn.click();
    } else {
      await page.getByTestId('new-collection-btn').click();
    }
    await page.getByTestId('prompt-input').fill('Test Collection Runner');
    await page.getByTestId('prompt-input').press('Enter');
    const colNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Test Collection Runner') });
    await expect(colNode).toBeVisible();

    // Open action menu for collection
    await colNode.hover();
    const actionMenuBtn = colNode.getByTestId('action-menu-btn');
    await actionMenuBtn.click();

    // Click "Run Collection"
    await page.getByTestId('action-menu-run-collection').click();

    // Verify modal is open
    const modal = page.getByTestId('collection-runner-modal');
    await expect(modal).toBeVisible();

    // Click Run (force click even if disabled due to no requests)
    const runBtn = page.getByTestId('collection-runner-run-btn');
    await runBtn.click({ force: true });
  });
});

/** QA-35: the runner's Data File picker used the browser-localised native input ("����� ����"). It must show an English label. */
test('Run Collection data-file picker shows an English "Choose file" label', async ({ page }) => {
  await registerUser(page, 'qa35');
  await createCollectionUi(page, 'RunCol');
  await openNodeMenu(page, 'RunCol');
  await page.getByTestId('action-menu-run-collection').click();
  const modal = page.getByTestId('collection-runner-modal');
  await expect(modal).toBeVisible();
  await expect(modal.getByText('Choose file', { exact: true })).toBeVisible();
  await expect(page.getByTestId('collection-runner-data-file')).toHaveClass(/sr-only/); // visually hidden native input
});

// QA-36: Passed/Failed counts for responses without tests are unexplained.
test('QA-36: runner Passed/Failed boxes explain how a request is counted', async ({ page }) => {
  await registerUser(page, 'qa36', 'Runner User');

  await page.getByTestId('new-collection-empty-btn').click();
  await page.getByTestId('prompt-input').fill('Run Col');
  await page.getByTestId('prompt-submit').click();

  const node = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Run Col') });
  await node.hover();
  await startNewRequest(page, node);
  await page.getByTestId('prompt-input').fill('R1');
  await page.getByTestId('prompt-submit').click();

  await node.hover();
  await node.getByTestId('action-menu-btn').click();
  await page.getByTestId('action-menu-run-collection').click();
  await page.getByTestId('collection-runner-run-btn').click();

  await expect(page.getByTestId('runner-passed')).toHaveAttribute('title', /no tests.*2xx or 3xx/i);
  await expect(page.getByTestId('runner-failed')).toHaveAttribute('title', /no tests.*400 or more/i);
});

/** UX: the runner title has no colon; Escape closes the runner. */
test('Run dialog title has no colon', async ({ page }) => {
  await registerUser(page, 'uxrun');
  await createCollectionUi(page, 'RunCol');
  await openNodeMenu(page, 'RunCol');
  await page.getByTestId('action-menu-run-collection').click();
  await expect(page.getByTestId('collection-runner-modal').getByRole('heading')).toHaveText('Run “RunCol”');
});

test('Escape closes the collection runner', async ({ page }) => {
  await registerUser(page, 'esc_modals');
  const newBtn = page.getByTestId('new-collection-empty-btn');
  if (await newBtn.isVisible().catch(() => false)) await newBtn.click();
  else await page.getByTestId('new-collection-btn').click();
  await page.getByTestId('prompt-input').fill('Esc Col');
  await page.getByTestId('prompt-submit').click();
  const colNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Esc Col') });
  await colNode.hover();
  await colNode.getByTestId('action-menu-btn').click();
  await page.getByTestId('action-menu-run-collection').click();
  const runner = page.getByTestId('collection-runner-modal');
  await expect(runner).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(runner).toBeHidden();
});
});

test('[FILE-VARS][CLI-PANEL] what the command-line runner needs is in the exports: the collection names the file variable, the environment carries its file', async ({ page }) => {
  const { wsId } = await scene(page, { method: 'POST', body: { mode: 'form-data', formData: [{ key: 'doc', value: '', type: 'file', enabled: true, var: 'contract' }] } }, [envVar('host', 'h')]);
  const envId = (await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json())[0]._id;
  const data = Buffer.from('<doc>cli</doc>');
  const sha256 = await fileVar(page, wsId, 'contract', data, { envId, name: 'contract.xml', contentType: 'application/xml', mode: 'asis' });
  await page.reload();
  await expect(page.getByTestId('workspace-select')).toBeVisible();
  await pickOption(page, 'env-select', 'EnvA');
  await openNodeMenu(page, 'Col');
  await page.getByTestId('action-menu-run-collection').click();
  await page.getByTestId('collection-runner-cli-btn').click();
  const panel = page.getByTestId('collection-runner-cli-panel');
  // NEWMAN: a collection file carries no files, so Newman cannot send this one; the panel says so.
  await expect(page.getByTestId('collection-runner-cli-gaps')).toContainText("won't run under Newman");
  await expect(page.getByTestId('collection-runner-cli-gaps')).toContainText('a file field');
  let dl = page.waitForEvent('download');
  await panel.getByRole('button', { name: 'Export collection' }).click();
  const collection = JSON.parse(fs.readFileSync((await (await dl).path())!, 'utf8'));
  expect(collection.item[0].request.body.formdata[0]).toMatchObject({ key: 'doc', type: 'file', var: 'contract' });

  await panel.getByRole('button', { name: 'Export environment' }).click();
  await expect(page.getByTestId('export-dialog')).toContainText('Include files (1 file, 14 B)');
  dl = page.waitForEvent('download');
  await page.getByTestId('export-go').click();
  const environment = JSON.parse(fs.readFileSync((await (await dl).path())!, 'utf8'));
  expect(environment.values.find((v: any) => v.key === 'contract').file.sha256).toBe(sha256);
  expect(environment._reqSpace_files[sha256]).toEqual({ contentType: 'application/xml', data: data.toString('base64') });
});

// UX-K4: "Run folder…" runs only that folder, sub-folders included.
test('[UX-K4] Run folder lists and runs only the requests of that folder', async ({ page }) => {
  await registerUser(page, 'runfolder');
  await createCollectionUi(page, 'RF Col');
  await addViaMenu(page, 'RF Col', 'new-request', 'Outside');
  await addViaMenu(page, 'RF Col', 'new-folder', 'Inner');
  await treeNode(page, 'Inner').click();
  await startNewRequest(page, 'Inner');
  await page.getByTestId('prompt-input').fill('Inside');
  await page.getByTestId('prompt-input').press('Enter');
  await openNodeMenu(page, 'Inner');
  await page.getByTestId('action-menu-run-folder').click();
  await expect(page.getByTestId('runner-scope')).toHaveText('In RF Col · 1 request, sub-folders included');
  await expect(page.getByTestId('collection-runner-row')).toHaveCount(1);
  await expect(page.getByTestId('collection-runner-row')).toContainText('Inside');
});
