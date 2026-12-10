import { test, expect, type Page } from '../fixtures';
import { startNewRequest, registerUser, createCollectionUi, addViaMenu, openNodeMenu } from '../helpers';
import { makeUser } from './invite-helpers';

/**
 * `SharedCollectionPage`, the public page a share link opens. `share.spec.ts`
 * only ever asserted on the JSON the API returns, never on the page.
 * Tests run in order: the later ones log in as the owner created by the first.
 */
test.describe('Shared page, viewer fork, fork options', () => {
  test.describe.configure({ mode: 'serial' });

  const ts = Date.now();

  async function register(page: Page, name: string, email: string) {
    await registerUser(page, 'reg', name, email);
  }

  test('the public share page lists the requests and can run one', async ({ page, context }) => {
    await register(page, 'Share Page Owner', `sharepage_${ts}@example.com`);

    await page.getByTestId('new-collection-empty-btn').click();
    await page.getByTestId('prompt-input').fill('Public Collection');
    await page.getByTestId('prompt-input').press('Enter');
    const col = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Public Collection') });
    await expect(col).toBeVisible();

    await col.hover();
    await startNewRequest(page, col);
    await page.getByTestId('prompt-input').fill('Public Request');
    await page.getByTestId('prompt-input').press('Enter');
    await page.getByTestId('node-Public Request').click();
    await page.getByTestId('request-url-input').fill('https://public.example.com/data');
    await page.getByTestId('request-save-btn').click();
    await expect(page.getByTestId('dirty-indicator')).toBeHidden();

    await col.hover();
    await col.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-share').click();
    await page.getByTestId('share-link-require-code').uncheck();
    await page.getByTestId('share-link-generate-btn').click();
    const link = await page.getByTestId('share-link-result').inputValue();
    expect(link.length).toBeGreaterThan(0);
    const shortId = new URL(link).pathname.split('/').pop()!;

    // Open the link in a context with no session at all — this is what a
    // recipient actually sees.
    const anon = await context.browser()!.newContext();
    const anonPage = await anon.newPage();
    await anonPage.route('https://public.example.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"shared":true}' })
    );
    await anonPage.goto(`/share/${shortId}`);

    await expect(anonPage.getByTestId('shared-collection-name')).toHaveText('Public Collection');
    await expect(anonPage.getByTestId('shared-request-name')).toHaveText('Public Request');
    await expect(anonPage.getByTestId('shared-request-url')).toHaveText('https://public.example.com/data');
    await expect(anonPage.getByTestId('share-meta')).toContainText(/Shared.*Changes you make stay in this tab.*link expires/);

    // The Play button runs the request from the recipient's own browser.
    await anonPage.getByTestId('shared-request-run-btn').click();
    // The viewer sees a readable response: status line and body.
    const result = anonPage.getByTestId('shared-request-result');
    await expect(result).toContainText('200', { timeout: 15000 });
    await expect(result).toContainText('shared');

    await anon.close();
  });

  test('with two requests, a run only fills in its own row', async ({ page, context }) => {
    await page.goto('/login');
    await page.getByTestId('login-email').fill(`sharepage_${ts}@example.com`);
    await page.getByTestId('login-password').fill('password123');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('workspace-select')).toBeVisible();

    const col = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Public Collection') });
    await col.hover();
    await startNewRequest(page, col);
    await page.getByTestId('prompt-input').fill('Second Public Request');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('node-Second Public Request')).toBeVisible();
    await page.getByTestId('node-Second Public Request').click();
    await page.getByTestId('request-url-input').fill('https://public.example.com/second');
    await page.getByTestId('request-save-btn').click();
    await expect(page.getByTestId('dirty-indicator')).toBeHidden();

    await col.hover();
    await col.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-share').click();
    await page.getByTestId('share-link-require-code').uncheck();
    await page.getByTestId('share-link-generate-btn').click();
    const shortId = new URL(await page.getByTestId('share-link-result').inputValue()).pathname.split('/').pop()!;

    const anon = await context.browser()!.newContext();
    const anonPage = await anon.newPage();
    await anonPage.route('https://public.example.com/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ which: new URL(route.request().url()).pathname }),
      })
    );
    await anonPage.goto(`/share/${shortId}`);
    await expect(anonPage.getByTestId('shared-request-row')).toHaveCount(2);

    // Run only the second row. The share payload carries no ids, so every row
    // used to share one undefined key: the result landed under both rows and
    // both buttons disabled together.
    await anonPage.getByTestId('shared-request-run-btn').nth(1).click();
    await expect(anonPage.getByTestId('shared-request-result')).toHaveCount(1);
    await expect(anonPage.getByTestId('shared-request-result')).toContainText('/second');
    await expect(anonPage.getByTestId('shared-request-row').nth(0)
      .getByTestId('shared-request-result')).toHaveCount(0);

    await anon.close();
  });

  test('a revoked link shows an error page, not a blank one', async ({ page, context }) => {
    await page.goto('/login');
    await page.getByTestId('login-email').fill(`sharepage_${ts}@example.com`);
    await page.getByTestId('login-password').fill('password123');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('workspace-select')).toBeVisible();

    const col = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Public Collection') });
    await col.hover();
    await col.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-share').click();
    await page.getByTestId('share-link-generate-btn').click();
    const link = await page.getByTestId('share-link-result').inputValue();
    const shortId = new URL(link).pathname.split('/').pop()!;

    const revoke = page.waitForResponse(
      (r) => r.url().includes(`/share/${shortId}`) && r.request().method() === 'DELETE'
    );
    await page.getByTestId('share-result-active-links').click();
    await page.getByRole('button', { name: `Revoke link /share/${shortId}` }).click();
    await page.getByRole('button', { name: 'Revoke link', exact: true }).click();
    expect((await revoke).status()).toBe(200);

    const anon = await context.browser()!.newContext();
    const anonPage = await anon.newPage();
    await anonPage.goto(`/share/${shortId}`);
    // An explicit message, not an endless "Loading shared collection..." and
    // not a bounce to /login.
    await expect(anonPage.getByTestId('shared-collection-error')).toContainText(/not found|expired/i, { timeout: 15000 });
    expect(new URL(anonPage.url()).pathname).toBe(`/share/${shortId}`);
    await anon.close();
  });

  test('requests are grouped under their folders in sidebar order (UX-023)', async ({ page, context }) => {
    await registerUser(page, 'sharegroup', 'Share Group Owner');
    await createCollectionUi(page, 'Grouped Collection');
    await addViaMenu(page, 'Grouped Collection', 'new-request', 'Root Req');
    await addViaMenu(page, 'Grouped Collection', 'new-folder', 'Users');
    await addViaMenu(page, 'Users', 'new-request', 'List users');
    await addViaMenu(page, 'Users', 'new-folder', 'Admin');
    await addViaMenu(page, 'Admin', 'new-request', 'List admins');

    await openNodeMenu(page, 'Grouped Collection');
    await page.getByTestId('action-menu-share').click();
    await page.getByTestId('share-link-require-code').uncheck();
    await page.getByTestId('share-link-generate-btn').click();
    const shortId = new URL(await page.getByTestId('share-link-result').inputValue()).pathname.split('/').pop()!;

    const anon = await context.browser()!.newContext();
    const anonPage = await anon.newPage();
    await anonPage.goto(`/share/${shortId}`);
    await expect(anonPage.getByTestId('shared-folder-name')).toHaveText(['Users', 'Admin']);
    // Like the tree: at each level the folders first, then the requests.
    await expect(anonPage.getByTestId('shared-request-name')).toHaveText(['List admins', 'List users', 'Root Req']);
    const admin = anonPage.getByRole('region', { name: 'Admin' });
    await expect(admin.getByTestId('shared-request-name')).toHaveText(['List admins']);
    await expect(anonPage.getByRole('region', { name: 'Users' }).getByTestId('shared-request-name')).toHaveText(['List admins', 'List users']);
    await anon.close();
  });
});

test.describe('Share page: access code, variables, sessionStorage', () => {
  // wrong codes and a locked link answer 401/423 on purpose
  test.use({ allowFpErrors: [/status code 40[134]|status code 423|responded (40[134]|423)/] });
  const idOf = (o: any) => (o.id ?? o._id) as string;

  async function seed(prefix: string, requests: Array<Record<string, any>>, share: Record<string, any>) {
    const u = await makeUser(prefix);
    const ws = (await (await u.ctx.get('/api/workspaces')).json()).find((w: any) => w.isPersonal);
    const col = await (await u.ctx.post(`/api/workspaces/${idOf(ws)}/collections`, { data: { name: 'Coded' } })).json();
    for (const r of requests) expect((await u.ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { method: 'GET', ...r } })).ok()).toBeTruthy();
    const link = await (await u.ctx.post(`/api/share/collection/${idOf(col)}`, { data: { expiresInDays: 7, ...share } })).json();
    return { u, link, col };
  }

  test('[SHARE-code] the page asks for the code, counts attempts from the server, warns before the last one, locks, and the creator unlocks', async ({ browser }) => {
    const { u, link } = await seed('shpc', [{ name: 'Ping', url: 'https://public.example.com/ping' }], {});
    const wrong = link.accessCode === '000000' ? '111111' : '000000';
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`/share/${link.shortId}`);
    // The code is never in the URL and the collection is not shown before it is entered.
    expect(page.url()).not.toContain(link.accessCode);
    await expect(page.getByTestId('share-code-gate')).toBeVisible();
    await expect(page.getByTestId('share-code-status')).toHaveText(''); // no counter before a wrong code
    await expect(page.getByTestId('shared-collection-name')).toHaveCount(0);

    await page.getByTestId('share-code-input').fill(wrong);
    await page.getByTestId('share-code-submit').click();
    await expect(page.getByTestId('share-code-status')).toHaveText('Wrong code. 2 tries left before this link locks for everyone.');
    await page.reload();
    await expect(page.getByTestId('share-code-status')).toHaveText('2 tries left before this link locks.'); // the server's count, not the page's
    await page.getByTestId('share-code-input').fill(wrong);
    await page.getByTestId('share-code-submit').click();
    await expect(page.getByTestId('share-code-status')).toHaveText('Wrong code. 1 try left before this link locks for everyone.');
    await expect(page.getByTestId('share-code-warning')).toHaveText('Last try. Another wrong code locks this link for everyone.');
    await expect(page.getByTestId('share-code-status')).toHaveAttribute('aria-live', 'polite');

    await page.getByTestId('share-code-input').fill(wrong);
    await page.getByTestId('share-code-submit').click();
    await expect(page.getByTestId('share-code-status')).toContainText('locked after too many wrong codes');
    // Locked for everyone, the right code included.
    const other = await (await browser.newContext()).newPage();
    await other.goto(`/share/${link.shortId}`);
    await expect(other.getByTestId('share-code-status')).toContainText('locked after too many wrong codes');

    expect((await u.ctx.post(`/api/share/${link.shortId}/reset`, { data: { action: 'unlock' } })).ok()).toBeTruthy();
    await page.reload();
    await page.getByTestId('share-code-input').fill(link.accessCode);
    await page.getByTestId('share-code-submit').click();
    await expect(page.getByTestId('shared-collection-name')).toHaveText('Coded');
    // The token lives in this tab's sessionStorage, so a reload stays open; a new tab asks again.
    await page.reload();
    await expect(page.getByTestId('shared-collection-name')).toHaveText('Coded');
    const fresh = await ctx.newPage();
    await fresh.goto(`/share/${link.shortId}`);
    await expect(fresh.getByTestId('share-code-gate')).toBeVisible();
    await ctx.close();
  });

  test('[SHARE-vars] link values fill the URL, a missing value is asked for and kept in this tab only, an empty host blocks the send, private targets warn', async ({ browser }) => {
    const { link } = await seed('shpv', [
      { name: 'Login', url: '{{baseUrl}}/login?u={{phone}}' },
      { name: 'Hosty', url: 'https://{{host}}.example.com/x' },
      { name: 'Local', url: 'http://localhost:9/x' },
    ], {
      accessCode: { enabled: false },
      variables: { mode: 'custom', items: [{ key: 'baseUrl', value: 'https://api.example.test' }, { key: 'phone', prompt: true }, { key: 'host', prompt: true }] },
    });
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const sent: string[] = [];
    await page.route('https://api.example.test/**', (route) => { sent.push(route.request().url()); return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}', headers: { 'access-control-allow-origin': '*' } }); });
    await page.goto(`/share/${link.shortId}`);

    const panel = page.getByTestId('share-variables-panel');
    await expect(panel).toContainText('Variables');
    await expect(page.getByTestId('share-var-input-baseUrl')).toHaveValue('https://api.example.test');
    await expect(page.getByTestId('share-var-input-phone')).toHaveValue('');
    const row = (n: string) => page.getByTestId('shared-request-row').filter({ hasText: n });
    await expect(row('Login').getByTestId('shared-var-chip').first()).toHaveText('{{baseUrl}}');
    await expect(row('Local').getByTestId('shared-private-warning')).toBeVisible();
    await expect(row('Local').getByTestId('shared-private-warning')).toHaveText('This sends from your computer to a local address.');
    await expect(row('Local').getByTestId('shared-private-warning')).not.toHaveClass(/text-delete/); // neutral info, not an error
    await expect(row('Login').getByTestId('shared-request-run-btn')).toHaveText('Send'); // a visible label, not an icon only

    // Missing value: the public modal asks, saves to sessionStorage only, then sends.
    const posts: string[] = [];
    page.on('request', r => { if (r.method() !== 'GET') posts.push(r.url()); });
    await row('Login').getByTestId('shared-request-run-btn').click();
    const modal = page.getByTestId('missing-variables-modal');
    await expect(modal).toHaveAttribute('data-mode', 'public');
    await expect(modal.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
    await expect(modal.getByRole('button', { name: 'Send with blanks' })).toBeVisible();
    await expect(modal).not.toContainText(/scope|environment/i);
    await modal.getByTestId('missing-var-value-phone').fill('555-0100');
    await modal.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(row('Login').getByTestId('shared-request-result')).toContainText('200', { timeout: 15000 });
    expect(sent[0]).toBe('https://api.example.test/login?u=555-0100');
    expect(posts.filter(u => u.includes('/api/'))).toEqual([]); // nothing went to the server
    await expect(row('Login').getByTestId('shared-resolved-url')).toContainText('https://api.example.test/login?u=555-0100');
    const stored = await page.evaluate((id) => sessionStorage.getItem(`reqspace.share.${id}.vars`), link.shortId);
    expect(JSON.parse(stored!)).toEqual({ phone: '555-0100' });

    // A reload of the tab keeps it (no prompt); a new tab asks again.
    await page.reload();
    await expect(page.getByTestId('share-var-input-phone')).toHaveValue('555-0100');
    const tab2 = await ctx.newPage();
    await tab2.goto(`/share/${link.shortId}`);
    await expect(tab2.getByTestId('share-var-input-phone')).toHaveValue('');

    // An empty variable in the host blocks the send, even with "Send without them".
    await page.getByTestId('shared-request-row').filter({ hasText: 'Hosty' }).getByTestId('shared-request-run-btn').click();
    await page.getByTestId('missing-variables-modal').getByRole('button', { name: 'Send with blanks' }).click();
    await expect(page.getByTestId('shared-block-note')).toContainText('Nothing was sent');
    await ctx.close();
  });

  test('[SHARE-cors] a CORS failure explains itself and offers the extension, the desktop app, or a fork', async ({ browser }) => {
    const { link } = await seed('shpcors', [{ name: 'Blocked', url: 'https://blocked.example.test/x' }], { accessCode: { enabled: false } });
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.route('https://blocked.example.test/**', (route) => route.abort('failed'));
    await page.goto(`/share/${link.shortId}`);
    await page.getByTestId('shared-request-run-btn').click();
    const note = page.getByTestId('shared-cors-note');
    await expect(note).toContainText('blocked');
    await expect(note.getByRole('button', { name: /extension or desktop app/ })).toBeVisible();
    await expect(note.getByRole('link', { name: /Sign in to fork/ })).toBeVisible();
    await ctx.close();
  });

  test('[SHARE-code-reset] a correct code clears earlier typos: a fresh visitor sees no counter', async ({ browser }) => {
    const { link } = await seed('shprs', [{ name: 'Ping', url: 'https://public.example.com/ping' }], {});
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`/share/${link.shortId}`);
    await page.getByTestId('share-code-input').fill(link.accessCode === '000000' ? '111111' : '000000');
    await page.getByTestId('share-code-submit').click();
    await expect(page.getByTestId('share-code-status')).toContainText('2 tries left');
    await page.getByTestId('share-code-input').fill(link.accessCode);
    await page.getByTestId('share-code-submit').click();
    await expect(page.getByTestId('shared-collection-name')).toBeVisible();
    const fresh = await (await browser.newContext()).newPage();
    await fresh.goto(`/share/${link.shortId}`);
    await expect(fresh.getByTestId('share-code-status')).toHaveText('');
    await ctx.close();
  });

  test('[SHARE-page-ux] header says who shared it and the note; the variable tag follows what was typed; the dialog lists every used variable; a non-address is not sent; a revoked link offers no login', async ({ browser }) => {
    const { u, link } = await seed('shpux', [
      { name: 'Signup', url: '{{baseUrl}}/signup?plan={{plan}}' },
    ], {
      accessCode: { enabled: false }, label: 'Signup flow for the Acme QA team',
      variables: { mode: 'custom', items: [{ key: 'baseUrl', value: '828618' }, { key: 'plan', prompt: true }] },
    });
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const sent: string[] = [];
    await page.route('http://828618/**', (route) => { sent.push(route.request().url()); return route.abort(); });
    await page.goto(`/share/${link.shortId}`);
    const meta = page.getByTestId('share-meta');
    await expect(meta).toContainText('Shared by');
    await expect(meta).toContainText('Changes you make stay in this tab');
    await expect(meta).toContainText('link expires');
    await expect(meta).not.toContainText(/\d:\d\d:\d\d/); // no seconds
    await expect(page.getByTestId('share-note')).toHaveText('Signup flow for the Acme QA team');

    await expect(page.getByTestId('share-variables-heading')).toContainText('1 to fill in');
    const card = page.getByTestId('share-var-card').filter({ hasText: 'plan' });
    await expect(card).toContainText('fill in');
    await page.getByTestId('share-var-input-plan').fill('pro');
    await expect(card).toContainText('your value');
    await expect(card).not.toContainText('fill in');
    await expect(page.getByTestId('share-variables-heading')).toContainText('all set');
    await page.getByTestId('share-var-input-plan').fill('');

    // The dialog lists every variable the request uses, empty first, focus on the first empty one.
    await page.getByTestId('shared-request-run-btn').click();
    const modal = page.getByTestId('missing-variables-modal');
    await expect(modal).toContainText('Fill in 1 value to send “Signup”');
    await expect(modal.locator('[data-testid^="missing-var-value-"]')).toHaveCount(2);
    await expect(modal.getByTestId('missing-var-value-plan')).toBeFocused();
    // Values that came with the link are not asked for: they sit in a collapsed section.
    await expect(modal.getByTestId('missing-var-value-baseUrl')).toBeHidden();
    await modal.getByText('Values from the link (1) — change').click();
    await expect(modal.getByTestId('missing-var-value-baseUrl')).toHaveValue('828618');
    await modal.getByTestId('missing-var-value-plan').fill('pro');
    await modal.getByRole('button', { name: 'Send', exact: true }).click();
    // 828618 is not a web address: say so, and send nothing.
    await expect(page.getByTestId('shared-block-note')).toContainText('is not a web address');
    await expect(page.getByTestId('shared-block-note')).toContainText('{{baseUrl}}');
    expect(sent).toEqual([]);

    // A stranger who opens a revoked link gets no login link.
    expect((await u.ctx.delete(`/api/share/${link.shortId}`)).ok()).toBeTruthy();
    const gone = await (await browser.newContext()).newPage();
    await gone.goto(`/share/${link.shortId}`);
    await expect(gone.getByRole('heading', { name: 'This link no longer works' })).toBeVisible();
    await expect(gone.getByRole('link', { name: /login/i })).toHaveCount(0);
    await expect(gone.getByTestId('shared-collection-error')).not.toContainText('not found');
    await ctx.close();
  });

  test('[SHARE-ctype] a JSON body is sent as application/json, like the main app', async ({ browser }) => {
    const { link } = await seed('shpct', [
      { name: 'Post', method: 'POST', url: 'https://echo.example.test/in', body: { mode: 'raw', raw: '{"a":1}' } },
    ], { accessCode: { enabled: false } });
    const page = await (await browser.newContext()).newPage();
    let seen: { ct?: string; body?: string } = {};
    await page.route('https://echo.example.test/**', (route) => {
      const r = route.request();
      if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
      seen = { ct: r.headers()['content-type'], body: r.postData() ?? undefined };
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}', headers: { 'access-control-allow-origin': '*' } });
    });
    await page.goto(`/share/${link.shortId}`);
    await page.getByTestId('shared-request-run-btn').click();
    await expect(page.getByTestId('shared-request-result')).toContainText('200', { timeout: 15000 });
    expect(seen.ct).toMatch(/^application\/json/);
    expect(JSON.parse(seen.body!)).toEqual({ a: 1 });
  });
  // The recipient edits a copy that lives in this tab (sessionStorage); the shared original and the server never change.
  function echo(page: Page, host: string) {
    const seen: { method: string; url: string; body?: string }[] = [];
    return page.route(`https://${host}/**`, (route) => {
      const r = route.request();
      if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
      seen.push({ method: r.method(), url: r.url(), body: r.postData() ?? undefined });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}', headers: { 'access-control-allow-origin': '*' } });
    }).then(() => seen);
  }

  test('[SHARE-edit] a recipient edits the URL, method and body, sends the edit, keeps it on reload but not in a new tab; reset has undo; nothing is written to the server', async ({ browser }) => {
    const { u, link } = await seed('shpe', [
      { name: 'Users', url: 'https://echo.example.test/users/alice' },
      { name: 'Form', method: 'POST', url: 'https://echo.example.test/form', body: { mode: 'urlencoded', urlencoded: [{ key: 'phoneNumber', value: '111', enabled: true }] } },
    ], { accessCode: { enabled: false } });
    const payload = async () => JSON.stringify(await (await u.ctx.get(`/api/share/${link.shortId}`)).json());
    const original = await payload();
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const seen = await echo(page, 'echo.example.test');
    const writes: string[] = [];
    page.on('request', r => { if (r.url().includes('/api/') && r.method() !== 'GET') writes.push(`${r.method()} ${r.url()}`); });
    await page.goto(`/share/${link.shortId}`);
    const row = (n: string) => page.getByTestId('shared-request-row').filter({ hasText: n });

    // Collapsed by default; the chevron opens the editor.
    await expect(row('Users').getByTestId('shared-request-edit-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(row('Users').getByTestId('shared-request-edited-badge')).toHaveCount(0);
    await row('Users').getByTestId('shared-request-edit-toggle').click();
    await expect(row('Users').getByTestId('shared-request-edit-toggle')).toHaveAttribute('aria-expanded', 'true');
    await row('Users').getByTestId('shared-request-url-input').fill('https://echo.example.test/users/bob?x=1');
    await expect(row('Users').getByTestId('shared-request-edited-badge')).toHaveText('Edited');
    await expect(row('Users').getByTestId('shared-tab-changed-params')).toBeVisible(); // the URL's query is the Params table
    await expect(page.getByTestId('share-edits-summary')).toContainText('1 request edited in this tab');
    await row('Users').getByTestId('shared-request-method').click();
    await page.getByTestId('shared-request-method-option-DELETE').click(); // the list opens in a portal
    await row('Users').getByTestId('shared-request-url-input').press('Control+Enter'); // sends the edit
    await expect(row('Users').getByTestId('shared-request-result')).toContainText('200', { timeout: 15000 });
    expect(seen.at(-1)).toMatchObject({ method: 'DELETE', url: 'https://echo.example.test/users/bob?x=1' });

    // Body: a form field of the second request.
    await row('Form').getByTestId('shared-request-edit-toggle').click();
    await row('Form').getByTestId('shared-tab-body').click();
    await row('Form').getByLabel('Value, row 1').fill('555');
    await expect(row('Form').getByTestId('shared-tab-changed-body')).toBeVisible();
    await row('Form').getByTestId('shared-request-run-btn').click();
    await expect(row('Form').getByTestId('shared-request-result')).toContainText('200', { timeout: 15000 });
    expect(seen.at(-1)!.body).toBe('phoneNumber=555');

    // A reload keeps the edits; a new tab has none; the server-side payload never changed.
    await page.reload();
    await expect(page.getByTestId('share-edits-summary')).toContainText('2 requests edited in this tab');
    await expect(row('Users').getByTestId('shared-request-url')).toHaveText('https://echo.example.test/users/bob?x=1');
    const tab2 = await ctx.newPage();
    await tab2.goto(`/share/${link.shortId}`);
    await expect(tab2.getByTestId('shared-request-edited-badge')).toHaveCount(0);
    await expect(tab2.getByTestId('share-edits-summary')).toHaveCount(0);
    await expect(tab2.getByTestId('shared-request-url').first()).toHaveText('https://echo.example.test/users/alice');

    // Reset one: immediate, with an undo.
    await row('Users').getByTestId('shared-request-edit-toggle').click();
    await row('Users').getByTestId('shared-request-reset').click();
    await expect(row('Users').getByTestId('shared-request-edited-badge')).toHaveCount(0);
    await expect(row('Users').getByTestId('shared-request-url')).toHaveText('https://echo.example.test/users/alice');
    await page.getByTestId('toast-info').getByRole('button', { name: 'Undo' }).click();
    await expect(row('Users').getByTestId('shared-request-url')).toHaveText('https://echo.example.test/users/bob?x=1');
    await expect(row('Users').getByTestId('shared-request-edited-badge')).toBeVisible();

    // Reset all asks first.
    await page.getByTestId('share-reset-all').click();
    await expect(page.getByTestId('confirm-btn')).toBeVisible();
    await expect(page.getByText('Your edits to 2 requests in this tab will be lost. Variable values you typed are kept.')).toBeVisible();
    await page.getByTestId('confirm-btn').click();
    await expect(page.getByTestId('shared-request-edited-badge')).toHaveCount(0);
    expect(await page.evaluate((id) => sessionStorage.getItem(`reqspace.share.${id}.edits`), link.shortId)).toBeNull();

    expect(writes).toEqual([]);
    expect(await payload()).toBe(original);
    await ctx.close();
  });

  test('[SHARE-view-hb] a recipient sees a request\'s headers and JSON body without opening anything, and the editor tabs show them too', async ({ browser }) => {
    const { link } = await seed('shvhb', [
      { name: 'Create', method: 'POST', url: 'https://echo.example.test/in', headers: [{ key: 'X-Trace', value: 'abc-123', enabled: true }, { key: 'Content-Type', value: 'application/json', enabled: true }], body: { mode: 'raw', rawLanguage: 'json', raw: '{"hello":"world"}' } },
    ], { accessCode: { enabled: false } });
    const page = await (await browser.newContext()).newPage();
    await page.goto(`/share/${link.shortId}`);
    const row = page.getByTestId('shared-request-row').filter({ hasText: 'Create' });
    // Collapsed: a read-only summary already shows both.
    const summary = row.getByTestId('shared-request-summary');
    await expect(summary).toContainText('X-Trace');
    await expect(summary).toContainText('abc-123');
    await expect(summary).toContainText('"hello"');
    // Open: the Headers and Body tabs hold the real data.
    await row.getByTestId('shared-request-edit-toggle').click();
    await row.getByTestId('shared-tab-headers').click();
    await expect(row.getByLabel('Key, row 1')).toHaveValue('X-Trace');
    await expect(row.getByLabel('Value, row 1')).toHaveValue('abc-123');
    await row.getByTestId('shared-tab-body').click();
    await expect(row.getByTestId('body-mode-raw').locator('input')).toBeChecked();
    const monaco = row.getByTestId('monaco-editor-container');
    await expect(monaco).toContainText('{', { timeout: 15000 });
    expect((await monaco.boundingBox())!.height).toBeGreaterThan(150); // not collapsed to a sliver
    await expect(monaco).toContainText('hello'); // the pretty-printed second line is drawn
    await expect(row.getByTestId('shared-request-summary')).toHaveCount(0);
  });

  test('[SHARE-snapshots] saved responses show under their request, read-only, with no secret values', async ({ browser }) => {
    const { u, link, col } = await seed('shsnap', [{ name: 'Quote', url: 'https://api.example.test/q' }], { accessCode: { enabled: false } });
    const reqId = idOf((await (await u.ctx.get(`/api/collections/${idOf(col)}/requests`)).json())[0]);
    const saved = await u.ctx.post(`/api/requests/${reqId}/snapshots`, { data: {
      name: 'Happy path', description: 'USD quote', includeSecrets: true,
      request: { method: 'GET', url: 'https://api.example.test/q', headers: [{ key: 'Authorization', value: 'Bearer SNAP-S3CRET', enabled: true }, { key: 'X-Trace', value: 't-1', enabled: true }] },
      response: { status: 200, statusText: 'OK', headers: { 'content-type': 'application/json', 'set-cookie': 'sid=SNAP-COOKIE' }, body: '{"price":12.5}', responseTime: 7, size: 14 },
    } });
    expect(saved.status(), await saved.text()).toBe(201);
    const page = await (await browser.newContext()).newPage();
    await page.goto(`/share/${link.shortId}`);
    const row = page.getByTestId('shared-request-row').filter({ hasText: 'Quote' });
    const toggle = row.getByTestId('shared-snapshot-toggle');
    await expect(toggle).toContainText('1');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    const node = row.getByTestId('shared-snapshot-node');
    await expect(node).toContainText('Happy path');
    await expect(node).toContainText('200');
    await node.click();
    const view = row.getByTestId('shared-snapshot-view');
    await expect(view).toContainText('USD quote');
    await expect(view.getByTestId('shared-snapshot-request-headers')).toContainText('t-1');
    await expect(view.getByTestId('shared-snapshot-response-body')).toContainText('12.5');
    await expect(view.getByRole('button', { name: /restore|send|save/i })).toHaveCount(0);
    for (const s of ['SNAP-S3CRET', 'SNAP-COOKIE']) await expect(page.locator('body')).not.toContainText(s);

    // UX P3: a snapshot whose default name already starts with the status ("200 OK · 10:22") does not say 200 twice.
    expect((await u.ctx.post(`/api/requests/${reqId}/snapshots`, { data: {
      name: '200 OK · 10:22', request: { method: 'GET', url: 'https://api.example.test/q', headers: [] },
      response: { status: 200, statusText: 'OK', headers: {}, body: '{}', responseTime: 3, size: 2 },
    } })).status()).toBe(201);
    await page.reload();
    await row.getByTestId('shared-snapshot-toggle').click();
    const dflt = row.getByTestId('shared-snapshot-node').filter({ hasText: '200 OK · 10:22' });
    await expect(dflt).toBeVisible();
    expect((await dflt.innerText()).match(/200/g)).toHaveLength(1);
  });

  test('[SHARE-edit-vars] a variable added while editing is asked for and kept; a link secret is never shown; a changed original shows the stale banner', async ({ browser }) => {
    const { u, link, col } = await seed('shpev', [
      { name: 'Login', url: 'https://api.example.test/login?k={{apiKey}}' },
    ], {
      accessCode: { enabled: false },
      variables: { mode: 'custom', items: [{ key: 'apiKey', value: 'S3CRET-VALUE', secret: true }], allowSecretKeys: ['apiKey'] },
    });
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const seen = await echo(page, 'api.example.test');
    await page.goto(`/share/${link.shortId}`);
    const row = page.getByTestId('shared-request-row').filter({ hasText: 'Login' });

    // The link's secret: used, but there is nothing to reveal and it is masked everywhere on the page.
    await expect(page.getByTestId('share-var-link-secret')).toHaveText('Set by the link · hidden');
    await expect(page.getByRole('button', { name: /Show apiKey|Hide apiKey/ })).toHaveCount(0);
    await expect(row.getByTestId('shared-resolved-url')).toContainText('k=••••');
    expect(await page.evaluate(() => document.body.innerText + [...document.querySelectorAll('input')].map(i => i.value).join())).not.toContain('S3CRET-VALUE');

    await row.getByTestId('shared-request-edit-toggle').click();
    await row.getByTestId('shared-request-url-input').fill('https://api.example.test/login?k={{apiKey}}&u={{userId}}');
    // The new name shows in the panel at once; the Variables tab points at it.
    await expect(page.getByTestId('share-var-input-userId')).toHaveValue('');
    await row.getByTestId('shared-tab-variables').click();
    await expect(row.getByTestId('shared-request-vars')).toContainText('{{userId}}');
    await expect(row.getByTestId('shared-request-vars')).toContainText('fill in');
    await row.getByTestId('shared-var-goto-userId').click();
    await expect(page.getByTestId('share-var-input-userId')).toBeFocused();

    await row.getByTestId('shared-request-run-btn').click();
    const modal = page.getByTestId('missing-variables-modal');
    await expect(modal).toContainText('Fill in 1 value to send “Login”');
    await expect(modal).not.toContainText('apiKey');
    await modal.getByTestId('missing-var-value-userId').fill('42');
    await modal.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(row.getByTestId('shared-request-result')).toContainText('200', { timeout: 15000 });
    expect(seen.at(-1)!.url).toBe('https://api.example.test/login?k=S3CRET-VALUE&u=42'); // the secret still goes out
    expect(JSON.parse((await page.evaluate((id) => sessionStorage.getItem(`reqspace.share.${id}.vars`), link.shortId))!)).toEqual({ userId: '42' });
    await page.reload();
    await expect(page.getByTestId('share-var-input-userId')).toHaveValue('42');
    await page.getByTestId('share-vars-clear').click();
    await expect(page.getByTestId('share-var-input-userId')).toHaveValue('');

    // The owner changes the request after the recipient edited it.
    const reqId = (await (await u.ctx.get(`/api/collections/${col.id ?? col._id}/requests`)).json())[0];
    const id = (reqId.id ?? reqId._id) as string;
    expect((await u.ctx.put(`/api/requests/${id}`, { data: { url: 'https://api.example.test/v2/login?k={{apiKey}}' } })).ok()).toBeTruthy();
    await page.reload();
    await row.getByTestId('shared-request-edit-toggle').click();
    await expect(row.getByTestId('shared-request-stale')).toContainText('The person who shared this changed the request after you edited it.');
    await row.getByRole('button', { name: 'Keep my version' }).click();
    await expect(row.getByTestId('shared-request-stale')).toHaveCount(0);
    await expect(row.getByTestId('shared-request-url-input')).toHaveValue('https://api.example.test/login?k={{apiKey}}&u={{userId}}');
    expect((await u.ctx.put(`/api/requests/${id}`, { data: { url: 'https://api.example.test/v3/login?k={{apiKey}}' } })).ok()).toBeTruthy();
    await page.reload();
    await row.getByTestId('shared-request-edit-toggle').click();
    await row.getByRole('button', { name: 'Use the new version' }).click();
    await expect(row.getByTestId('shared-request-url-input')).toHaveValue('https://api.example.test/v3/login?k={{apiKey}}');
    await expect(row.getByTestId('shared-request-edited-badge')).toHaveCount(0);
    await ctx.close();
  });
});
