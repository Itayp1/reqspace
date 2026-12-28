import { test, expect, type Page } from '../fixtures';
import { startNewRequest, registerUser, createCollectionUi, addViaMenu, openNodeMenu, selectWorkspace, expectWorkspaceListed, openNewWorkspace, apiAs, expectToast, treeNode, expandNode, openEmailForm, acceptInvites } from '../helpers';
import { makeUser, makeWorkspace } from './invite-helpers';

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
    await page.getByTestId('share-tab-link').click(); // Share opens on People (collection access)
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
    await expect(anonPage.getByTestId('share-meta')).toContainText(/Shared.*link expires/);
    // [UX-L2] the page says what happens to a visitor's changes, not "read-only".
    await expect(anonPage.getByTestId('share-scope-line')).toHaveText('Shared link. Your changes stay in this tab; the original is not changed.');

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
    await openEmailForm(page);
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
    await page.getByTestId('share-tab-link').click(); // Share opens on People (collection access)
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
    await openEmailForm(page);
    await page.getByTestId('login-email').fill(`sharepage_${ts}@example.com`);
    await page.getByTestId('login-password').fill('password123');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('workspace-select')).toBeVisible();

    const col = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Public Collection') });
    await col.hover();
    await col.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-share').click();
    await page.getByTestId('share-tab-link').click(); // Share opens on People (collection access)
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
    await page.getByTestId('share-tab-link').click(); // Share opens on People (collection access)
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
  // wrong codes answer 401, and 429 once this browser must wait
  test.use({ allowFpErrors: [/status code 40[134]|status code 429|responded (40[134]|429)/] });
  const idOf = (o: any) => (o.id ?? o._id) as string;

  async function seed(prefix: string, requests: Array<Record<string, any>>, share: Record<string, any>) {
    const u = await makeUser(prefix);
    const ws = (await (await u.ctx.get('/api/workspaces')).json()).find((w: any) => w.isPersonal);
    const col = await (await u.ctx.post(`/api/workspaces/${idOf(ws)}/collections`, { data: { name: 'Coded' } })).json();
    for (const r of requests) expect((await u.ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { method: 'GET', ...r } })).ok()).toBeTruthy();
    const link = await (await u.ctx.post(`/api/share/collection/${idOf(col)}`, { data: { expiresInDays: 7, ...share } })).json();
    return { u, link, col };
  }

  test('[SHARE-code][R4-LINK-LOCK] the page asks for the code, counts this browser\'s attempts, warns before the last one, makes only this browser wait', async ({ browser }) => {
    const { u, link } = await seed('shpc', [{ name: 'Ping', url: 'https://public.example.com/ping' }], {});
    const wrong = link.accessCode === '000000' ? '111111' : '000000';
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`/share/${link.shortId}`);
    // The code is never in the URL and the collection is not shown before it is entered.
    expect(page.url()).not.toContain(link.accessCode);
    await expect(page.getByTestId('share-code-gate')).toBeVisible();
    await expect(page.getByTestId('share-code-status')).toHaveText(''); // no counter before a wrong code
    await expect(page.getByTestId('share-code-owner')).toContainText('“Coded”'); // R5-SHARE-GATE: whose link it is, nothing more
    await expect(page.getByTestId('shared-collection-name')).toHaveCount(0);

    await page.getByTestId('share-code-input').fill(wrong);
    await page.getByTestId('share-code-submit').click();
    await expect(page.getByTestId('share-code-status')).toHaveText('Wrong code. 2 tries left.');
    await page.reload();
    await expect(page.getByTestId('share-code-status')).toHaveText('2 tries left.'); // the server's count, not the page's
    await page.getByTestId('share-code-input').fill(wrong);
    await page.getByTestId('share-code-submit').click();
    await expect(page.getByTestId('share-code-status')).toHaveText('Wrong code. 1 try left.');
    await expect(page.getByTestId('share-code-warning')).toHaveText('Last try. Another wrong code makes this network wait before it can try again.');
    await expect(page.getByTestId('share-code-status')).toHaveAttribute('aria-live', 'polite');

    await page.getByTestId('share-code-input').fill(wrong);
    await page.getByTestId('share-code-submit').click();
    await expect(page.getByTestId('share-code-status')).toContainText('Too many wrong codes from this network. Try again in');
    // The wait follows the network, not a browser-chosen id: a second browser here waits too, and the link is not "locked for everyone".
    const other = await (await browser.newContext()).newPage();
    await other.goto(`/share/${link.shortId}`);
    await expect(other.getByTestId('share-code-gate')).toBeVisible();
    await expect(other.getByTestId('shared-collection-name')).toHaveCount(0);

    // The creator's reset lifts the wait.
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

  test('[SHARE-vars] link values fill the URL, a missing value is asked for and kept in this tab only, an empty host blocks the send, a request to your own computer gets one note, a tag and a clear "nothing answered"', async ({ browser }) => {
    // The page itself runs on localhost here, so "localhost" would be the page's own host (no note): 127.0.0.1 is not.
    const { link } = await seed('shpv', [
      { name: 'Login', url: '{{baseUrl}}/login?u={{phone}}' },
      { name: 'Hosty', url: 'https://{{host}}.example.com/x' },
      { name: 'Local', url: 'http://127.0.0.1:9/x' },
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
    // One note above the list (not a line under every request), and a tag on the request it is about.
    const localNote = page.getByTestId('share-local-note');
    await expect(localNote).toHaveCount(1);
    await expect(localNote).toHaveAttribute('role', 'note');
    await expect(localNote).toContainText('Requests marked “Your computer” go to your own computer');
    await expect(localNote).toContainText('Their address is 127.0.0.1:9. localhost means the computer you are using now, not ');
    await expect(localNote).toContainText('They work only if this API is running on your computer. If you can’t reach it, ask ');
    await expect(localNote.getByTestId('share-local-change-var')).toHaveCount(0); // the host is written in the URL
    await expect(localNote).not.toHaveClass(/text-delete/); // neutral info, not an error
    await expect(row('Local').getByTestId('shared-target-tag')).toHaveText('Your computer');
    await expect(row('Local').getByTestId('shared-target-tag')).toHaveAttribute('title', 'localhost is your own computer. Send works only if this API is running on it.');
    await expect(row('Login').getByTestId('shared-target-tag')).toHaveCount(0);
    await expect(page.getByText('This sends from your computer to a local address.')).toHaveCount(0);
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

    // Nothing runs on the visitor's port 9: the note says where it looked and what to do, not "CORS".
    await row('Local').getByTestId('shared-request-run-btn').click();
    await expect(row('Local').getByTestId('shared-block-note')).toContainText(/^Nothing answered at 127\.0\.0\.1:9 on your computer\. Is this API running there\? If you don’t run it yourself, ask .+ for the API’s address\./, { timeout: 15000 });
    await expect(row('Local').getByTestId('shared-note-change-var')).toHaveCount(0);

    // baseUrl pointed at this computer: Login gets the tag too, the note offers "Change baseUrl", and it follows the value.
    await page.getByTestId('share-var-input-baseUrl').fill('http://127.0.0.1:1');
    await expect(row('Login').getByTestId('shared-target-tag')).toHaveText('Your computer');
    await expect(localNote).toContainText('Their address is 127.0.0.1:1.');
    await expect(localNote).toContainText('If the API runs somewhere else, put its address in baseUrl under Variables.');
    await row('Login').getByTestId('shared-request-run-btn').click();
    await expect(row('Login').getByTestId('shared-block-note')).toContainText('Nothing answered at 127.0.0.1:1 on your computer. Is this API running there? If it runs somewhere else, put its address in baseUrl under Variables.', { timeout: 15000 });
    await row('Login').getByTestId('shared-note-change-var').click();
    await expect(page.getByTestId('share-var-input-baseUrl')).toBeFocused();
    await localNote.getByTestId('share-local-change-var').click();
    await expect(page.getByTestId('share-var-input-baseUrl')).toBeFocused();
    expect(await page.getByTestId('share-var-input-baseUrl').evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart!, el.selectionEnd!))).toBe('http://127.0.0.1:1');
    await page.getByTestId('share-var-input-baseUrl').fill('https://api.example.test');
    await expect(row('Login').getByTestId('shared-target-tag')).toHaveCount(0);
    await expect(localNote).toContainText('Their address is 127.0.0.1:9.');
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
    await expect(note.getByRole('link', { name: /Sign in to save a copy/ })).toBeVisible();
    await ctx.close();
  });

  test('[UX-L4] [UX-L9] a closed card shows the description and header notes; its name is a button', async ({ browser }) => {
    const { link } = await seed('shpdesc', [{ name: 'Described', url: 'https://public.example.com/x', description: 'Returns one order.\nMore below.', headers: [{ key: 'X-Trace', value: '1', enabled: true, description: 'any id' }] }], { accessCode: { enabled: false } });
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`/share/${link.shortId}`);
    await expect(page.getByTestId('shared-request-description-line')).toHaveText('Returns one order.');
    await expect(page.getByTestId('shared-summary-headers')).toContainText('any id');
    const toggle = page.getByRole('button', { name: 'Edit Described' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await page.getByTestId('shared-request-name').click();
    await expect(page.getByRole('button', { name: 'Close Described' })).toHaveAttribute('aria-expanded', 'true');
    await ctx.close();
  });

  test('[UX-L1] a link that failed to load offers a retry instead of saying it is dead', async ({ browser }) => {
    const { link } = await seed('shpnet', [{ name: 'Ping', url: 'https://public.example.com/ping' }], { accessCode: { enabled: false } });
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.route(`**/api/share/${link.shortId}`, (route) => route.abort('failed'));
    await page.goto(`/share/${link.shortId}`);
    await expect(page.getByRole('heading', { name: 'Could not load this link' })).toBeVisible();
    await expect(page.getByTestId('shared-collection-error')).toHaveText('Check your connection and try again.');
    await page.unroute(`**/api/share/${link.shortId}`);
    await page.getByTestId('shared-retry').click();
    await expect(page.getByTestId('shared-collection-name')).toHaveText('Coded');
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

  // EXPLORE-R3-EMPTYURL: a shared request with no URL did nothing on Send; the reason went only to the console.
  test('a shared request with no URL says why nothing was sent', async ({ browser }) => {
    const { link } = await seed('shempty', [{ name: 'Health check', url: '' }], { accessCode: { enabled: false } });
    const page = await (await browser.newContext()).newPage();
    await page.goto(`/share/${link.shortId}`);
    await page.getByTestId('shared-request-run-btn').click();
    await expect(page.getByTestId('shared-block-note')).toContainText('Nothing was sent: this request has no URL');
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
    await expect(page.getByTestId('share-scope-line')).toContainText('Your changes stay in this tab');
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

    // EXPLORE-R3-NOTIME: a saved time shows; an example with no time (0, e.g. imported) shows none, not "0 ms".
    await row.getByTestId('shared-snapshot-node').filter({ hasText: 'Happy path' }).click();
    await expect(row.getByTestId('shared-snapshot-response-title')).toHaveText('Response · 200 OK · 7 ms');
    expect((await u.ctx.post(`/api/requests/${reqId}/snapshots`, { data: {
      name: 'Imported example', request: { method: 'GET', url: 'https://api.example.test/q', headers: [] },
      response: { status: 200, statusText: 'OK', headers: {}, body: '{}', responseTime: 0, size: 2 },
    } })).status()).toBe(201);
    await page.reload();
    await row.getByTestId('shared-snapshot-toggle').click();
    await row.getByTestId('shared-snapshot-node').filter({ hasText: 'Imported example' }).click();
    await expect(row.getByTestId('shared-snapshot-response-title')).toHaveText('Response · 200 OK');
  });

  test('[EXPLORE-R3-DESC] [DESCRIPTIONS] the collection, folder and request descriptions are drawn as Markdown, line breaks kept', async ({ browser }) => {
    const { u, link, col } = await seed('shdesc', [], { accessCode: { enabled: false } });
    expect((await u.ctx.put(`/api/collections/${idOf(col)}`, { data: { description: 'Line one\n\n**Line two**' } })).ok()).toBeTruthy();
    const fol = await (await u.ctx.post(`/api/collections/${idOf(col)}/folders`, { data: { name: 'Orders', description: 'Folder line A\nFolder line B' } })).json();
    expect((await u.ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { method: 'GET', name: 'Get order', url: 'https://api.example.test/o', folderId: idOf(fol), description: 'Request line 1\nRequest line 2' } })).ok()).toBeTruthy();
    const page = await (await browser.newContext()).newPage();
    await page.goto(`/share/${link.shortId}`);
    const colDesc = page.getByTestId('share-description');
    await expect(colDesc.locator('p')).toHaveCount(2); // a blank line starts a new paragraph
    await expect(colDesc.locator('strong')).toHaveText('Line two');
    const folDesc = page.getByTestId('shared-folder').filter({ hasText: 'Orders' }).getByTestId('shared-folder-description');
    expect(await folDesc.innerText()).toBe('Folder line A\nFolder line B');
    const row = page.getByTestId('shared-request-row').filter({ hasText: 'Get order' });
    await expect(row.getByTestId('shared-request-description')).toHaveCount(0); // closed card: the summary only
    await row.getByTestId('shared-request-edit-toggle').click();
    expect(await row.getByTestId('shared-request-description').innerText()).toBe('Request line 1\nRequest line 2');
  });

  test('[DESCRIPTIONS] the share page draws tables and safe links, never runs HTML, loads no image and never resolves {{variables}}', async ({ browser }) => {
    const { u, link, col } = await seed('shdmd', [], { accessCode: { enabled: false } });
    const description = [
      '# Orders API',
      'Base: {{baseUrl}} · see [the team page](https://acme.test/team) · [bad](javascript:window.__xss=1)',
      '![pixel](https://tracker.test/p.gif)',
      '<img src=x onerror="window.__xss=2"><script>window.__xss=3</script>',
      '',
      '| Code | Meaning |',
      '|:-----|--------:|',
      '| 201 | **Created** |',
    ].join('\n');
    expect((await u.ctx.put(`/api/collections/${idOf(col)}`, { data: { description } })).ok()).toBeTruthy();
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const images: string[] = [];
    page.on('request', (r) => { if (r.url().includes('tracker.test')) images.push(r.url()); });
    await page.goto(`/share/${link.shortId}`);
    const d = page.getByTestId('share-description');
    await expect(d.locator('h1')).toHaveText('Orders API');
    await expect(d).toContainText('Base: {{baseUrl}}');
    const team = d.getByRole('link', { name: 'the team page' });
    await expect(team).toHaveAttribute('href', 'https://acme.test/team');
    await expect(team).toHaveAttribute('target', '_blank');
    await expect(team).toHaveAttribute('rel', 'noopener noreferrer nofollow');
    await expect(d.getByRole('link', { name: 'bad' })).toHaveCount(0);
    await expect(d.getByRole('link', { name: 'pixel' })).toHaveAttribute('href', 'https://tracker.test/p.gif');
    await expect(d.locator('img, script')).toHaveCount(0);
    await expect(d).toContainText('<img src=x onerror="window.__xss=2">');
    await expect(d.locator('thead th')).toHaveText(['Code', 'Meaning']);
    await expect(d.locator('tbody td strong')).toHaveText('Created');
    expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
    expect(images).toEqual([]);
    await ctx.close();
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
    await expect(row.getByTestId('shared-request-stale')).toContainText(/changed this request after you edited it\./);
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

  test('[SHARE-live] the open page shows the sharer\'s changes in place (counts, list, badges, a removed request kept until OK), a reload lists what changed since the last visit, a link turned off says so', async ({ browser }) => {
    const { u, link, col } = await seed('shplive', [
      { name: 'Get order', url: 'https://api.example.test/orders/1' },
      { name: 'Create order', method: 'POST', url: 'https://api.example.test/orders' },
      { name: 'Delete order', method: 'DELETE', url: 'https://api.example.test/orders/1' },
    ], { accessCode: { enabled: false } });
    const reqs = await (await u.ctx.get(`/api/collections/${idOf(col)}/requests`)).json();
    const idByName = (n: string) => idOf(reqs.find((r: any) => r.name === n));
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.clock.install(); // the page checks for changes every 30 s
    await page.goto(`/share/${link.shortId}`);
    const rows = page.getByTestId('shared-request-row');
    const row = (n: string) => rows.filter({ has: page.getByTestId('shared-request-name').filter({ hasText: new RegExp(`^${n}$`) }) });
    await expect(rows).toHaveCount(3);
    await expect(page.getByTestId('share-update-banner')).toHaveCount(0); // first visit: nothing to compare with
    await expect(page.getByTestId('share-updated')).toHaveCount(0);

    // The sharer adds, renames, changes and removes a request while the page is open.
    expect((await u.ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { method: 'GET', name: 'Refund order', url: 'https://api.example.test/refunds' } })).ok()).toBeTruthy();
    expect((await u.ctx.put(`/api/requests/${idByName('Get order')}`, { data: { name: 'Get one order' } })).ok()).toBeTruthy();
    expect((await u.ctx.put(`/api/requests/${idByName('Create order')}`, { data: { url: 'https://api.example.test/v2/orders' } })).ok()).toBeTruthy();
    expect((await u.ctx.delete(`/api/requests/${idByName('Delete order')}`)).ok()).toBeTruthy();
    await page.clock.fastForward(31_000);

    const banner = page.getByTestId('share-update-banner');
    await expect(banner).toHaveAttribute('role', 'status');
    await expect(page.getByTestId('share-update-title')).toHaveText(/updated this collection just now$/);
    await expect(page.getByTestId('share-update-summary')).toHaveText('1 request added, 1 renamed, 1 changed, 1 removed.');
    await expect(page.getByTestId('share-updated')).toHaveText('Updated just now');
    // Applied in place, with a badge on each request; the removed one stays, faded, until OK.
    await expect(rows).toHaveCount(4);
    await expect(row('Refund order').getByTestId('shared-change-badge')).toHaveText('New');
    await expect(row('Get one order').getByTestId('shared-change-badge')).toHaveText('Renamed · was “Get order”');
    await expect(row('Create order').getByTestId('shared-change-badge')).toHaveText('Changed: URL');
    await expect(row('Create order').getByTestId('shared-request-url')).toContainText('/v2/orders');
    const gone = row('Delete order');
    await expect(gone).toHaveAttribute('data-removed', 'true');
    await expect(gone.getByTestId('shared-change-badge')).toHaveText('Removed');
    await expect(gone.getByTestId('shared-request-run-btn')).toBeDisabled();
    await expect(gone.getByTestId('shared-removed-note')).toContainText('removed this request. It goes away when you click OK above.');

    await page.getByTestId('share-show-changes').click();
    await expect(page.getByTestId('share-show-changes')).toHaveText('Hide changes');
    await expect(page.getByTestId('share-change-item')).toHaveText(['Added: Refund order', 'Renamed: Get order → Get one order', 'Changed: Create order (URL)', 'Removed: Delete order']);
    await page.getByTestId('share-change-item').filter({ hasText: 'Added: Refund order' }).click();
    await expect(row('Refund order')).toHaveClass(/ring-2/); // the request it points at flashes

    await page.getByTestId('share-changes-ok').click();
    await expect(banner).toHaveCount(0);
    await expect(rows).toHaveCount(3);
    await expect(page.getByTestId('shared-change-badge')).toHaveCount(0);

    // Nothing changed: the next check shows nothing.
    await page.clock.fastForward(31_000);
    await expect(banner).toHaveCount(0);

    // A later visit lists what changed since the last one (this browser keeps what it saw).
    expect((await u.ctx.put(`/api/requests/${idByName('Get order')}`, { data: { name: 'Get an order' } })).ok()).toBeTruthy();
    await page.reload();
    // Seen earlier today: the time says when, not only the date (EXPLORE-R3-SEENTIME).
    await expect(page.getByTestId('share-update-title')).toHaveText(/^Changed since you last opened this page \(today \d{1,2}:\d{2}/);
    await expect(page.getByTestId('share-update-summary')).toHaveText('1 request renamed.');
    await expect(row('Get an order').getByTestId('shared-change-badge')).toHaveText('Renamed · was “Get one order”');
    await page.getByTestId('share-changes-ok').click();
    await page.reload();
    await expect(rows).toHaveCount(3);
    await expect(banner).toHaveCount(0);

    // The sharer turns the link off: the page stays, and says it gets no more updates.
    expect((await u.ctx.delete(`/api/share/${link.shortId}`)).ok()).toBeTruthy();
    await page.clock.fastForward(31_000);
    await expect(page.getByTestId('share-link-off')).toContainText('turned off this link');
    await expect(page.getByTestId('share-link-off')).toContainText('This page stays open until you close it, but it won’t get updates and the link won’t open again.');
    await expect(rows).toHaveCount(3);
    await ctx.close();
  });

  test('[SHARE-live-edit] a request the visitor edited and the sharer changed keeps the visitor\'s edit and asks, naming the sharer', async ({ browser }) => {
    const { u, link, col } = await seed('shplived', [{ name: 'Create order', method: 'POST', url: 'https://api.example.test/orders' }], { accessCode: { enabled: false } });
    const id = idOf((await (await u.ctx.get(`/api/collections/${idOf(col)}/requests`)).json())[0]);
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.clock.install();
    await page.goto(`/share/${link.shortId}`);
    const row = page.getByTestId('shared-request-row');
    await row.getByTestId('shared-request-edit-toggle').click();
    await row.getByTestId('shared-request-url-input').fill('https://api.example.test/orders?mine=1');
    await expect(row.getByTestId('shared-request-edited-badge')).toBeVisible();

    expect((await u.ctx.put(`/api/requests/${id}`, { data: { url: 'https://api.example.test/v2/orders' } })).ok()).toBeTruthy();
    await page.clock.fastForward(31_000);
    await expect(page.getByTestId('share-update-summary')).toHaveText('1 request changed. Your edits to Create order are kept.');
    await expect(row.getByTestId('shared-request-url-input')).toHaveValue('https://api.example.test/orders?mine=1'); // never overwritten
    await expect(row.getByTestId('shared-request-stale')).toContainText(/^.+ changed this request after you edited it\./);
    await row.getByRole('button', { name: 'Keep my version' }).click();
    await expect(row.getByTestId('shared-request-stale')).toHaveCount(0);
    await expect(row.getByTestId('shared-request-url-input')).toHaveValue('https://api.example.test/orders?mine=1');
    await ctx.close();
  });

  // R6-SAME-EVERY-SERVER: a request with an empty address does not change with the server, so it gets no "Same on every server" tag.
  test('[R6-SAME-EVERY-SERVER] a request whose address is empty shows no "Same on every server" tag; a fixed address still does', async ({ browser }) => {
    const { link } = await seed('shpempty', [
      { name: 'Blank request', url: '' },
      { name: 'Health', url: 'https://status.example.test/health' },
    ], {
      accessCode: { enabled: false },
      servers: { items: [{ name: 'Test', address: 'http://127.0.0.1:9' }, { name: 'Production', address: 'https://api.example.test', live: true }] },
    });
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`/share/${link.shortId}`);
    const row = (n: string) => page.getByTestId('shared-request-row').filter({ hasText: n });
    await expect(row('Health').getByTestId('shared-fixed-tag')).toHaveText('Same on every server');
    await expect(row('Blank request').getByTestId('shared-fixed-tag')).toHaveCount(0);
    await ctx.close();
  });

  // SHARE-SERVERS (public-link-clarity §4). The page runs on localhost, so Test is 127.0.0.1 (the page's own host gets no note).
  test('[SHARE-SERVERS] the visitor picks a server: the address and every "Will send to" follow, the local note offers the other server, a live server asks before POST, Other address, kept after a reload', async ({ browser }) => {
    const { link } = await seed('shpsrv', [
      { name: 'Get order', url: '{{baseUrl}}/orders/7' },
      { name: 'Create order', method: 'POST', url: '{{baseUrl}}/orders', body: { mode: 'raw', raw: '{"qty":1}' } },
      { name: 'Health', url: 'https://status.example.test/health' },
    ], {
      accessCode: { enabled: false },
      variables: { mode: 'custom', items: [{ key: 'baseUrl', value: 'https://ignored.example.test' }] },
      servers: { items: [{ name: 'Test', address: 'http://127.0.0.1:9' }, { name: 'Production', address: 'https://api.example.test', live: true }] },
    });
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const seen = await echo(page, 'api.example.test');
    await page.goto(`/share/${link.shortId}`);
    const row = (n: string) => page.getByTestId('shared-request-row').filter({ hasText: n });
    const bar = page.getByTestId('share-server-bar');
    await expect(bar.getByRole('radio')).toHaveText(['Test', /^Production\s*Live$/, 'Other address']);
    await expect(page.getByTestId('share-server-Test')).toHaveAttribute('aria-checked', 'true'); // the default: the first one
    await expect(page.getByTestId('share-server-address')).toHaveText('Requests go to http://127.0.0.1:9');
    await expect(page.getByTestId('share-server-live-note')).toHaveCount(0);
    await expect(page.getByTestId('share-server-live-legend')).toHaveText('Live marks a server with real data. Sending to it asks you to confirm first.'); // R5-SHARE-LIVE-LEGEND
    await expect(page.getByTestId('share-var-input-baseUrl')).toHaveCount(0); // chosen above, not under Variables
    await expect(row('Get order').getByTestId('shared-resolved-url')).toHaveText('Will send to: http://127.0.0.1:9/orders/7');
    await expect(row('Health').getByTestId('shared-fixed-tag')).toHaveText('Same on every server');
    await expect(row('Health').getByTestId('shared-fixed-tag')).toHaveAttribute('title', 'This request doesn’t change with the server you choose.');
    await expect(row('Get order').getByTestId('shared-fixed-tag')).toHaveCount(0);

    // Test is on the visitor's computer: the note names it and offers Production instead of "Change baseUrl".
    const note = page.getByTestId('share-local-note');
    await expect(note).toContainText('Test is on your own computer');
    await expect(note).toContainText('Their address is 127.0.0.1:9. localhost means the computer you are using now, not ');
    await expect(note).toContainText('They work only if this API is running on your computer. Production uses https://api.example.test.');
    await expect(note.getByTestId('share-local-change-var')).toHaveCount(0);
    await row('Get order').getByTestId('shared-request-run-btn').click();
    await expect(row('Get order').getByTestId('shared-block-note')).toContainText('Nothing answered at 127.0.0.1:9 on your computer. Is this API running there? Or choose another server above.', { timeout: 15000 });
    await note.getByTestId('share-local-switch').click();

    await expect(page.getByTestId('share-server-Production')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('share-server-address')).toHaveText('Requests go to https://api.example.test');
    await expect(page.getByTestId('share-server-live-note')).toHaveText('Production is a live server. Requests here use real data.');
    await expect(row('Get order').getByTestId('shared-resolved-url')).toHaveText('Will send to: https://api.example.test/orders/7');
    await expect(page.getByTestId('share-local-note')).toHaveCount(0);

    // GET goes without asking; POST to the live server asks first, Cancel sends nothing.
    await row('Get order').getByTestId('shared-request-run-btn').click();
    await expect(row('Get order').getByTestId('shared-request-result')).toContainText('200', { timeout: 15000 });
    await row('Create order').getByTestId('shared-request-run-btn').click();
    const ask = page.getByTestId('share-live-confirm');
    await expect(ask).toBeVisible();
    await expect(ask).toContainText('Send to Production?');
    await expect(ask).toContainText(/Production is .+ live server \(https:\/\/api\.example\.test\)\. POST Create order can change real data there\./);
    await expect(page.getByTestId('live-cancel')).toBeFocused();
    await page.getByTestId('live-cancel').click();
    await expect(ask).toHaveCount(0);
    expect(seen.filter(r => r.method === 'POST')).toHaveLength(0);
    await row('Create order').getByTestId('shared-request-run-btn').click();
    await page.getByTestId('live-dont-ask').check();
    await page.getByTestId('live-send').click();
    await expect(row('Create order').getByTestId('shared-request-result')).toContainText('200', { timeout: 15000 });
    expect(seen.filter(r => r.method === 'POST').map(r => r.url)).toEqual(['https://api.example.test/orders']);
    await row('Create order').getByTestId('shared-request-run-btn').click(); // not asked again in this tab
    await expect.poll(() => seen.filter(r => r.method === 'POST').length).toBe(2);
    await expect(ask).toHaveCount(0);

    // Other address: an Address field; the requests follow what is typed. The choice is kept after a reload.
    await page.getByTestId('share-server-other').click();
    await expect(page.getByTestId('share-server-other-input')).toBeFocused();
    await page.getByTestId('share-server-other-input').fill('https://mine.example.test');
    await expect(row('Get order').getByTestId('shared-resolved-url')).toHaveText('Will send to: https://mine.example.test/orders/7');
    await page.reload();
    await expect(page.getByTestId('share-server-other')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('share-server-other-input')).toHaveValue('https://mine.example.test');
    await ctx.close();
  });

  test('[SHARE-SERVERS-one] with one server there is no switch: its address is baseUrl under Variables, from the link', async ({ browser }) => {
    const { link } = await seed('shpsrv1', [{ name: 'Get order', url: '{{baseUrl}}/orders/7' }], {
      accessCode: { enabled: false },
      servers: { items: [{ name: 'Production', address: 'https://api.example.test' }] },
    });
    const page = await (await browser.newContext()).newPage();
    await page.goto(`/share/${link.shortId}`);
    await expect(page.getByTestId('shared-request-row')).toHaveCount(1);
    await expect(page.getByTestId('share-server-bar')).toHaveCount(0);
    await expect(page.getByTestId('share-var-input-baseUrl')).toHaveValue('https://api.example.test');
    await expect(page.getByTestId('share-var-card').filter({ hasText: 'baseUrl' })).toContainText('from the link');
    await expect(page.getByTestId('shared-fixed-tag')).toHaveCount(0);
    await expect(page.getByTestId('shared-resolved-url')).toHaveText('Will send to: https://api.example.test/orders/7');
  });
});

test.describe("smart-fork", () => {
test.describe('Smart Fork (collection fork + auto-sync)', () => {
  test('fork from a shared workspace into the personal workspace, switch workspaces, and see an unmodified item update live via socket', async ({ browser }) => {
    const timestamp = Date.now();
    const userName = `Fork User ${timestamp}`;
    const wsAName = `Fork WS A ${timestamp}`;
    // Every user gets this auto-created on signup — it's the only valid fork
    // target (see routes/forks.ts's "shared → personal workspace" rule), so
    // the test never has to create it.
    const personalWsName = `${userName}'s Workspace`;
    const sourceColName = `Fork Source ${timestamp}`;
    const folderName = `Fork Folder ${timestamp}`;
    const forkName = `Forked Col ${timestamp}`;

    const context = await browser.newContext();
    const pageA = await context.newPage();

    // 1. Register (lands on the auto-created personal workspace)
    await registerUser(pageA, 'forkuser', userName);
    await expectWorkspaceListed(pageA, personalWsName);

    // 2. Create a shared workspace A (becomes active) to hold the fork source
    // — forking is not allowed to originate from the personal workspace.
    await openNewWorkspace(pageA);
    await pageA.getByTestId('prompt-input').fill(wsAName);
    await pageA.getByTestId('prompt-submit').click();
    await expectWorkspaceListed(pageA, wsAName);

    // 3. Create the source collection + a folder inside it, in workspace A
    await pageA.goto('/');
    const newColBtn = pageA.getByTestId('new-collection-empty-btn');
    if (await newColBtn.isVisible()) {
      await newColBtn.click();
    } else {
      await pageA.getByTestId('new-collection-btn').click();
    }
    await pageA.getByTestId('prompt-input').fill(sourceColName);
    await pageA.getByTestId('prompt-input').press('Enter');
    await expect(pageA.getByTestId(`node-${sourceColName}`).first()).toBeVisible();

    // Reload before interacting further: the tree occasionally renders a
    // transient duplicate node right after an optimistic create (a pre-existing
    // quirk unrelated to forking), which turns the next action-menu click
    // ambiguous. A reload re-fetches the authoritative, de-duplicated tree.
    await pageA.reload();
    const sourceColNode = pageA.locator('[data-testid="node-container"]', { has: pageA.getByTestId(`node-${sourceColName}`) }).first();
    await sourceColNode.getByTestId('action-menu-btn').click();
    await pageA.getByTestId('action-menu-new-folder').click();
    await pageA.getByTestId('prompt-input').fill(folderName);
    await pageA.getByTestId('prompt-input').press('Enter');
    await expect(pageA.getByTestId(`node-${folderName}`).first()).toBeVisible();
    await pageA.reload();

    // 4. Open a second tab (same session) on the personal workspace — the
    // fixed fork target — so it can observe fork events live without ever
    // calling the API directly.
    const pageB = await context.newPage();
    await pageB.goto('/');
    await selectWorkspace(pageB, { label: personalWsName });

    // 5. Fork the source collection from workspace A into the personal workspace
    await sourceColNode.getByTestId('action-menu-btn').click();
    await pageA.getByTestId('action-menu-fork-(auto-sync)').click();

    await pageA.getByTestId('fork-name-input').fill(forkName);
    await expect(pageA.getByTestId('fork-target-workspace')).toContainText(personalWsName);
    await pageA.getByTestId('fork-submit-btn').click();

    // Different active workspace (A) than the fixed target (personal) → toast fires
    await expect(pageA.getByText(/Saved a synced copy in/)).toBeVisible();

    // 6. pageA itself can also switch over and see it
    await selectWorkspace(pageA, { label: personalWsName });
    await expect(pageA.getByTestId(`node-${forkName}`).first()).toBeVisible();

    // 7. pageB, which never reloaded, sees the forked collection appear live
    // (server emits collection:created to the target workspace's room)
    await expect(pageB.getByTestId(`node-${forkName}`).first()).toBeVisible({ timeout: 15000 });
    await expandNode(pageB, forkName);
    await expect(pageB.getByTestId(`node-${folderName}`).first()).toBeVisible();

    // 8. Edit the source (still reachable from pageA, workspace A) — an item the
    // fork owner never touched, so it should sync forward automatically.
    await selectWorkspace(pageA, { label: wsAName });
    const renamedFolderName = `${folderName} Renamed`;
    // Re-expand the source collection (workspace switches collapse the tree)
    await expandNode(pageA, sourceColName);
    await expect(pageA.getByTestId(`node-${folderName}`).first()).toBeVisible();
    await pageA.getByTestId(`node-${folderName}`).first().hover();
    const folderNode = pageA.locator('[data-testid="node-container"]', { has: pageA.getByTestId(`node-${folderName}`) }).first();
    await folderNode.getByTestId('action-menu-btn').click();
    await pageA.getByTestId('action-menu-rename').click();
    await pageA.getByTestId('inline-rename-input').fill(renamedFolderName);
    await pageA.keyboard.press('Enter');
    await expect(pageA.getByTestId(`node-${renamedFolderName}`).first()).toBeVisible();

    // 9. pageB (still on the personal workspace, still never reloaded) sees the
    // rename land via the collection:fork-synced socket event — not a manual poll.
    await expect(pageB.getByTestId(`node-${renamedFolderName}`).first()).toBeVisible({ timeout: 15000 });
  });

  test('the fork action is not offered from within the personal workspace itself', async ({ page }) => {
    const timestamp = Date.now();
    const userName = `Fork Guard User ${timestamp}`;
    const colName = `Personal Col ${timestamp}`;

    await registerUser(page, 'forkguard', userName);

    const newColBtn = page.getByTestId('new-collection-empty-btn');
    if (await newColBtn.isVisible()) {
      await newColBtn.click();
    } else {
      await page.getByTestId('new-collection-btn').click();
    }
    await page.getByTestId('prompt-input').fill(colName);
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId(`node-${colName}`).first()).toBeVisible();

    await page.reload();
    const colNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId(`node-${colName}`) }).first();
    await colNode.getByTestId('action-menu-btn').click();
    await expect(page.getByTestId('action-menu-fork-(auto-sync)')).not.toBeVisible();
  });

  // ForkModal's copy-variables and copy-environment options; the assertions run after a reload in the target workspace.
  const ts = Date.now();

  async function register(page: Page, name: string, email: string) {
    await registerUser(page, 'reg', name, email);
  }

  test('forking with copy-variables and copy-environment carries both across', async ({ browser }) => {
    const ownerCtx = await browser.newContext();
    const owner = await ownerCtx.newPage();
    const email = `forkopts_${ts}@example.com`;
    await register(owner, 'Fork Options', email);

    // A shared (non-personal) workspace — the auto-sync fork is only offered
    // from one of those.
    await openNewWorkspace(owner);
    await owner.getByTestId('prompt-input').fill(`Fork Source ${ts}`);
    await owner.getByTestId('prompt-submit').click();
    await expectWorkspaceListed(owner, `Fork Source ${ts}`);

    await owner.getByTestId('new-collection-empty-btn').click();
    await owner.getByTestId('prompt-input').fill('Forkable Collection');
    await owner.getByTestId('prompt-input').press('Enter');
    const col = owner.locator('[data-testid="node-container"]', { has: owner.getByTestId('node-Forkable Collection') });
    await expect(col).toBeVisible();

    // Give the collection a variable, so copy-variables has something to copy.
    await col.hover();
    await col.getByTestId('action-menu-btn').click();
    await owner.getByTestId('action-menu-edit-settings').click();
    await owner.getByTestId('group-edit-variables-tab').click();
    await owner.getByTestId('group-add-var-btn').click();
    await owner.getByTestId('group-var-key-0').fill('forkedVar');
    await owner.getByTestId('group-var-val-0').fill('forked-value');
    await owner.getByTestId('group-edit-save-btn').click();

    // And an environment, for copy-environment.
    await owner.getByTestId('tab-environments').click();
    await owner.getByTestId('new-env-btn').click();
    await owner.getByTestId('prompt-input').fill('Fork Env');
    await owner.getByTestId('prompt-input').press('Enter');
    await expect(owner.getByTestId('env-node-Fork Env')).toBeVisible();
    await owner.getByTestId('tab-collections').click();

    await col.hover();
    await col.getByTestId('action-menu-btn').click();
    await owner.getByTestId('action-menu-fork-(auto-sync)').click();

    await expect(owner.getByTestId('fork-name-input')).toBeVisible();
    await owner.getByTestId('fork-name-input').fill('Forked With Options');
    // Both options, the two that nothing exercised before.
    await owner.getByTestId('fork-copy-vars-checkbox').check();
    await owner.getByTestId('fork-copy-env-select').selectOption({ label: 'Fork Env' });
    await owner.getByTestId('fork-submit-btn').click();
    await expect(owner.getByTestId('fork-name-input')).toBeHidden();

    // The fork lands in the personal workspace, which signup auto-creates
    // under this exact name (see routes/forks.ts's shared → personal rule).
    // Reload first, so everything below is read back from the server.
    const personal = "Fork Options's Workspace";
    await owner.reload();
    await expectWorkspaceListed(owner, personal);
    await selectWorkspace(owner, { label: personal });

    await expect(owner.getByTestId('node-Forked With Options')).toBeVisible();

    // The copied collection variable came along.
    const forked = owner.locator('[data-testid="node-container"]', { has: owner.getByTestId('node-Forked With Options') });
    await forked.hover();
    await forked.getByTestId('action-menu-btn').click();
    await owner.getByTestId('action-menu-edit-settings').click();
    await owner.getByTestId('group-edit-variables-tab').click();
    await expect(owner.getByTestId('group-var-key-0')).toHaveValue('forkedVar');
    await expect(owner.getByTestId('group-var-val-0')).toHaveValue('forked-value');
    await owner.keyboard.press('Escape');

    // And so did the environment, copied under the server's "(copy)" suffix.
    await owner.getByTestId('tab-environments').click();
    await expect(owner.getByTestId('env-node-Fork Env (copy)')).toBeVisible();

    await ownerCtx.close();
  });

  // FORK-DETACH: the fork's source workspace is deleted while the fork owner has the fork open; the fork
  // stays, loses its fork marker and menu action, and the owner gets a one-time notice. Then a manual detach.
  test('a fork whose source workspace is deleted becomes a regular collection, with a notice; editors can detach a fork by hand', async ({ page }) => {
    const t = Date.now();
    const owner = await makeUser('fdui_o');
    const sharedWs = await makeWorkspace(owner.ctx, `FD Shared ${t}`);
    const email = await registerUser(page, 'fdui_f', `FD Forker ${t}`);
    const forker = await apiAs(email);
    expect((await owner.ctx.post(`/api/workspaces/${sharedWs}/members`, { data: { email, role: 'editor' } })).ok()).toBeTruthy();
    await acceptInvites(forker);
    const col = await (await owner.ctx.post(`/api/workspaces/${sharedWs}/collections`, { data: { name: `FD Src ${t}` } })).json();
    const colId = col._id ?? col.id;
    expect((await owner.ctx.post(`/api/collections/${colId}/requests`, { data: { method: 'GET', name: 'FD Req', url: 'http://x.test/fd' } })).ok()).toBeTruthy();
    const personal = (await (await forker.get('/api/workspaces')).json()).find((w: any) => w.isPersonal);
    const forkA = `FD Fork A ${t}`, forkB = `FD Fork B ${t}`;
    for (const name of [forkA, forkB]) {
      const res = await forker.post(`/api/collections/${colId}/fork`, { data: { targetWorkspaceId: personal._id ?? personal.id, name } });
      expect(res.status(), await res.text()).toBe(201);
    }

    await page.reload();
    await expect(page.getByTestId(`node-${forkA}`)).toBeVisible();
    await expect(page.getByTestId(`fork-badge-${forkA}`)).toBeVisible();
    // UX P3: an svg with aria-label needs role=img to be announced.
    await expect(page.getByTestId(`fork-badge-${forkA}`)).toHaveAttribute('role', 'img');

    // Manual detach of fork B from its menu.
    await openNodeMenu(page, forkB);
    await page.getByTestId('action-menu-detach-from-source').click();
    // UX P1-5: it asks first; Cancel changes nothing.
    await expect(page.getByRole('alertdialog')).toContainText(`Stop syncing “${forkB}” from its source?`);
    await expect(page.getByRole('alertdialog')).toContainText("Your copy stays; this can't be undone.");
    await page.getByTestId('confirm-cancel-btn').click();
    await expect(page.getByTestId(`fork-badge-${forkB}`)).toBeVisible();
    await openNodeMenu(page, forkB);
    await page.getByTestId('action-menu-detach-from-source').click();
    await page.getByTestId('confirm-btn').click();
    await expectToast(page, 'success', /now a regular collection/);
    await expect(page.getByTestId(`fork-badge-${forkB}`)).toBeHidden();

    // The source workspace goes away: fork A stays, with its request, and the owner is told once.
    expect((await owner.ctx.delete(`/api/workspaces/${sharedWs}`)).ok()).toBeTruthy();
    await expectToast(page, 'info', /source of .* is no longer available/i);
    await expect(page.getByTestId(`fork-badge-${forkA}`)).toBeHidden();
    await treeNode(page, forkA).click();
    await expect(page.getByTestId('node-FD Req').first()).toBeVisible();
    await openNodeMenu(page, forkA);
    await expect(page.getByTestId('action-menu-detach-from-source')).toHaveCount(0);
    await page.keyboard.press('Escape');

    // After a reload nothing points at the gone source: no fork marker on either collection.
    await page.reload();
    await expect(page.getByTestId(`node-${forkA}`)).toBeVisible();
    await expect(page.getByTestId(`node-${forkB}`)).toBeVisible();
    await expect(page.getByTestId(/^fork-badge-/)).toHaveCount(0);
  });
});
});

test('[FILE-VARS] the share page shows file variables and file fields as Not shared', async ({ browser }) => {
  const u = await makeUser('shpfv');
  const ws = (await (await u.ctx.get('/api/workspaces')).json()).find((w: any) => w.isPersonal);
  const wsId = ws.id ?? ws._id;
  const data = Buffer.from('file-of-the-owner');
  const sha256 = (await import('crypto')).createHash('sha256').update(data).digest('hex');
  expect((await u.ctx.put(`/api/workspaces/${wsId}/files/${sha256}`, { data, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Type': 'text/plain' } })).ok()).toBeTruthy();
  const env = await (await u.ctx.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'QA', variables: [
    { key: 'contract', type: 'file', enabled: true, file: { sha256, name: 'contract.txt', contentType: 'text/plain', mode: 'asis' } },
  ] } })).json();
  const col = await (await u.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'WithFiles' } })).json();
  const colId = col.id ?? col._id;
  expect((await u.ctx.post(`/api/collections/${colId}/requests`, { data: { name: 'Up', method: 'POST', url: 'https://public.example.com/up', body: { mode: 'form-data', formData: [{ key: 'doc', value: '', type: 'file', enabled: true, var: 'contract' }, { key: 'att', value: 'salary-2026-private.pdf', type: 'file', enabled: true }] } } })).ok()).toBeTruthy();
  const link = await (await u.ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 7, accessCode: { enabled: false }, variables: { mode: 'environment', environmentId: env._id ?? env.id, items: [{ key: 'contract' }] } } })).json();

  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    await page.goto(`/share/${link.shortId}`);
    await expect(page.getByTestId('shared-collection-name')).toHaveText('WithFiles');
    await expect(page.getByTestId('share-bar')).toHaveText('Files are not included: they show as Not shared.');
    const card = page.getByTestId('share-var-not-shared');
    await expect(card).toHaveText('contract.txt · 17 B · Not shared');
    await expect(card).toHaveAttribute('title', 'Files are not included in share links.');
    await expect(page.getByTestId('share-var-input-contract')).toHaveCount(0);
    await page.getByTestId('shared-request-edit-toggle').click();
    await page.getByRole('tab', { name: /^Body/ }).click();
    // A field sent from a variable keeps the variable's name; a field with its own file reads "File · Not shared".
    await expect(page.getByTestId('not-shared')).toHaveText(['· Not shared', '· Not shared']);
    await expect(page.getByTestId('shared-request-row')).toContainText('{{contract}}');
    const own = page.getByTestId('not-shared').nth(1).locator('xpath=..');
    await expect(own).toContainText('File');
    await expect(own).toContainText('· Not shared');
    await expect(page.locator('body')).not.toContainText('salary-2026-private.pdf');
  } finally { await ctx.close(); }
});

// COLLECTION-ACCESS: public links are separate from People; a collection cannot be restricted any more (ACCESS-ONLY-RAISE), and its link works.
test('[COLLECTION-ACCESS] a public link works, and Share > People offers no restriction', async ({ page }) => {
  const email = await registerUser(page, 'ca_link');
  const api = await apiAs(email);
  const ws = ((await (await api.get('/api/workspaces')).json()) as any[])[0];
  const wsId = ws._id ?? ws.id;
  const other = await makeUser('ca_link_member');
  expect((await api.post(`/api/workspaces/${wsId}/members`, { data: { email: other.email, role: 'viewer' } })).ok()).toBeTruthy();
  await acceptInvites(other.ctx);
  const col = (await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Linked API' } })).json())._id;
  expect((await api.post(`/api/collections/${col}/requests`, { data: { name: 'Get', method: 'GET', url: 'https://x.test/g' } })).ok()).toBeTruthy();
  const link = await (await api.post(`/api/share/collection/${col}`, { data: { expiresInDays: 7, accessCode: { enabled: false } } })).json();
  await page.reload();
  await selectWorkspace(page, wsId);
  await openNodeMenu(page, 'Linked API');
  await page.getByTestId('action-menu-share').click();
  await expect(page.getByTestId('share-general')).toHaveCount(0);
  await expect(page.getByTestId('share-else-line')).toContainText('has their workspace role, or more');
  expect((await api.put(`/api/collections/${col}/access`, { data: { access: 'listed' } })).status()).toBe(400);
  const shortId = String(link.url).split('/').pop();
  expect((await page.request.get(`/api/share/${shortId}`)).ok()).toBeTruthy();
});

test('[UX-A10] a link that could not be copied is not shown as copied', async ({ page }) => {
  await registerUser(page, 'a10copy');
  await createCollectionUi(page, 'Copy Col');
  await openNodeMenu(page, 'Copy Col');
  await page.getByTestId('action-menu-share').click();
  await page.getByTestId('share-tab-link').click();
  await page.getByTestId('share-link-generate-btn').click();
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('denied')) } }));
  await page.getByRole('button', { name: 'Copy link' }).click();
  await expectToast(page, 'error', 'Could not copy. Select the text and copy it yourself.');
  await expect(page.getByRole('button', { name: 'Link copied' })).toHaveCount(0);
});
