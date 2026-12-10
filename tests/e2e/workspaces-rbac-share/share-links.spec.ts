import { test, expect, API_URL, request as pwRequest, type APIRequestContext, registerApi } from '../fixtures';
import { registerUser, createCollectionUi, openNodeMenu, startNewRequest } from '../helpers';

test.describe('Share Links', () => {
  test('should generate a link, strip sensitive data for anonymous view, and handle revocation', async ({ page, context, request }) => {
    const ts = Date.now();
    await registerUser(page, 'share', 'Test User');

    // Create a new collection
    await page.getByTestId('new-collection-empty-btn').click();
    await page.getByTestId('prompt-input').fill('Test Collection Share ' + ts);
    await page.getByTestId('prompt-input').press('Enter');
    
    // Create a request with sensitive data
    const colNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Test Collection Share ' + ts) });
    await expect(colNode).toBeVisible();
    await colNode.hover();
    await startNewRequest(page, colNode);
    await page.getByTestId('prompt-input').fill('Share Request');
    await page.getByTestId('prompt-input').press('Enter');

    // Creating the request expands the collection. Do not click the collection
    // row — that toggles it shut before the new request is in the tree.
    await expect(page.getByTestId('prompt-input')).toBeHidden();
    const requestNode = page.getByTestId('node-Share Request');
    await expect(requestNode).toBeVisible();
    await requestNode.click();

    await page.getByTestId('request-url-input').fill('https://example.com');

    // Add Auth (Bearer token)
    await page.getByTestId('req-tab-authorization').click();
    await page.getByTestId('auth-type-select').selectOption('bearer');
    await page.getByTestId('auth-bearer-token').fill('super-secret-token-123');
    
    // Add Test Script
    await page.getByTestId('req-tab-tests').click();
    await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.evaluate((text) => navigator.clipboard.writeText(text), 'pm.test("leak", function() { pm.expect(1).to.eql(1); });');
    await page.keyboard.press('ControlOrMeta+V');
    
    await expect(page.locator('.view-lines')).toContainText('leak');

    await page.getByTestId('request-save-btn').click();

    // Open context menu for the collection
    await colNode.hover();
    await colNode.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-share').click();

    // Verify modal is open
    const modal = page.getByTestId('share-link-modal');
    await expect(modal).toBeVisible();

    // "Anyone with the link" skips the access code, so the plain API read below needs no code.
    await page.getByTestId('share-link-require-code').uncheck();
    const generateBtn = page.getByTestId('share-link-generate-btn');
    await generateBtn.click();

    // Verify result is generated
    const resultInput = page.getByTestId('share-link-result');
    await expect(resultInput).toBeVisible();
    const linkVal = await resultInput.inputValue();
    expect(linkVal.length).toBeGreaterThan(0);
    
    const urlObj = new URL(linkVal);
    const shortId = urlObj.pathname.split('/').pop();
    
    const anonymousContext = await context.browser()!.newContext();
    const anonymousRequest = anonymousContext.request;
    
    const shareResponse = await anonymousRequest.get(`/api/share/${shortId}`);
    expect(shareResponse.status()).toBe(200);
    const shareData = await shareResponse.json();
    
    // Verify collection data is returned
    expect(shareData.collection.name).toBe('Test Collection Share ' + ts);
    
    // Verify sensitive data is stripped
    const reqData = shareData.requests[0];
    expect(reqData.name).toBe('Share Request');
    expect(reqData.auth?.type).toBe('bearer'); // Type is kept
    expect(reqData.auth?.bearer?.length).toBeFalsy(); // Token should be stripped
    expect(reqData.auth?.token).toBeUndefined();
    expect(reqData.testScript).toBeUndefined(); // Scripts should be stripped
    expect(reqData.preRequestScript).toBeUndefined();

    // Revoke the link. The click fires DELETE /share/:shortId without the
    // test being able to see it finish, so wait on the response — asserting
    // the 404 straight after the click raced the delete and got a 200.
    const revokePromise = page.waitForResponse(
      (res) => res.url().includes(`/share/${shortId}`) && res.request().method() === 'DELETE'
    );
    await page.getByTestId('share-result-active-links').click();
    await page.getByTestId('share-link-existing-revoke').click();
    await page.getByRole('button', { name: 'Revoke link', exact: true }).click();
    expect((await revokePromise).status()).toBe(200);

    // Assert revocation returns 404
    const revokedResponse = await anonymousRequest.get(`/api/share/${shortId}`);
    expect(revokedResponse.status()).toBe(404);
  });
});

/** UX (QA-56): the share dialog says what a link exposes, before generating it. */
test('Share dialog states what is and is not shared', async ({ page }) => {
  await registerUser(page, 'uxshare');
  await createCollectionUi(page, 'ShareCol');
  await openNodeMenu(page, 'ShareCol');
  await page.getByTestId('action-menu-share').click();
  await page.getByText('What’s shared?').click();
  const note = page.getByTestId('share-link-exposure');
  await expect(note).toContainText('Shared:');
  await expect(note).toContainText('Not shared:');
  await expect(note).toContainText('environment values');
  // SN-1: saved responses go out with the link.
  await expect(page.getByTestId('share-snapshots-notice')).toContainText('Saved responses');
});

test.describe('Share link M1.4', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  /**
   * M1.4 / finding 159. MANUAL_TEST_PLAN.md records a product DECISION: there is intentionally no
   * server-side proxy (shareProxyRouter) for the share page; requests run in the viewer's browser/extension.
   * So there is no product bug to fix and no SSRF surface to test. The closest meaningful test pins that
   * decision: the share link grants no server-side execution (no anonymous proxy that could reach
   * internal addresses) and the public payload is purely descriptive data.
   * This test passes both before and after (no code change was needed).
   */
  let seq = 0;
  const ip = () => `10.${200 + (seq++ % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
  const idOf = (o: any) => (o.id ?? o._id) as string;
  async function anon(): Promise<APIRequestContext> {
    return pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
  }

  test('[M1.4] share link exposes no server-side request execution (no proxy, so no SSRF surface)', async ({ baseURL }) => {
    const owner = await anon();
    const email = `m14_${Date.now()}_${Math.floor(Math.random() * 1e5)}@example.com`;
    expect((await registerApi(owner, { name: 'QA', email, password: 'password123' })).status()).toBe(201);
    const wsList = await (await owner.get('/api/workspaces')).json();
    const wsId = idOf(wsList.find((w: any) => w.isPersonal) ?? wsList[0]);
    const col = await (await owner.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'M14 col' } })).json();
    const rq = await owner.post(`/api/collections/${idOf(col)}/requests`, { data: { method: 'GET', name: 'internal', url: 'http://127.0.0.1:1/admin' } });
    expect(rq.ok()).toBeTruthy();
    const link = await (await owner.post(`/api/share/collection/${idOf(col)}`, { data: { expiresInDays: 7, accessCode: { enabled: false } } })).json();

    const viewer = await anon();
    const view = await viewer.get(`/api/share/${link.shortId}`);
    expect(view.status()).toBe(200);
    const body = await view.json();
    // Descriptive data only: nothing that tells the page to execute through the server.
    expect(JSON.stringify(body)).not.toMatch(/proxy|execute/i);

    // No anonymous (or owner) server-side execution endpoint hangs off the share link.
    for (const path of ['proxy', 'execute', 'run', 'send']) {
      for (const ctx of [viewer, owner]) {
        const res = await ctx.post(`/api/share/${link.shortId}/${path}`, {
          data: { method: 'GET', url: 'http://127.0.0.1:1/admin' },
          headers: { origin: new URL(baseURL!).origin },
        });
        expect([401, 403, 404], `${path} -> ${res.status()}`).toContain(res.status());
        expect(res.status()).not.toBeLessThan(400);
      }
    }
  });
});

test('BUG-03: an existing share link is still visible (and revocable) after the dialog is reopened', async ({ page }) => {
  await registerUser(page, 'bugshare');
  await createCollectionUi(page, 'Shared Later');
  await openNodeMenu(page, 'Shared Later');
  await page.getByTestId('action-menu-share').click();
  await page.getByTestId('share-link-generate-btn').click();
  await expect(page.getByTestId('share-link-result')).toBeVisible();
  // The code is on by default and shown once, next to the link.
  await expect(page.getByTestId('share-link-code')).toHaveText(/^\d{6}$/);
  await page.getByTestId('share-link-modal').getByRole('button', { name: 'Done' }).click();

  await openNodeMenu(page, 'Shared Later');
  await page.getByTestId('action-menu-share').click();
  await expect(page.getByTestId('share-link-modal')).toBeVisible();
  // The "Active links" tab lists links created earlier and lets the owner revoke them, after a confirmation.
  await page.getByTestId('share-tab-active').click();
  await expect(page.getByTestId('share-link-existing-row')).toHaveCount(1);
  await page.getByTestId('share-link-existing-revoke').click();
  await page.getByRole('button', { name: 'Revoke link', exact: true }).last().click();
  await expect(page.getByTestId('share-link-existing-row')).toHaveCount(0);
});

test('[SHARE-dialog] creator picks expiry and variables; a secret needs a confirmation; My shared links lists the link without values', async ({ page }) => {
  await registerUser(page, 'sharevars');
  await createCollectionUi(page, 'Vars Shared');
  await openNodeMenu(page, 'Vars Shared');
  await page.getByTestId('action-menu-share').click();

  await page.getByTestId('share-expiry-30').check();
  await expect(page.getByTestId('share-link-modal').getByText(/Ends on/)).toBeVisible();
  await page.getByTestId('share-label').fill('for QA');
  await page.getByTestId('share-vars-custom').check();
  await page.getByTestId('share-var-new').fill('baseUrl');
  await page.getByTestId('share-var-new').press('Enter');
  await page.getByTestId('share-var-new').fill('apiToken');
  await page.getByTestId('share-var-new').press('Enter');
  await page.getByTestId('share-var-value-baseUrl').fill('https://qa.example.test');
  await page.getByTestId('share-var-value-apiToken').fill('TOPSECRET123');
  await expect(page.getByTestId('share-vars-summary')).toHaveText('Shares 2 values · Recipient fills in 0');
  await page.getByTestId('share-var-include-apiToken').uncheck();
  await expect(page.getByTestId('share-vars-summary')).toHaveText('Shares 1 value · Recipient fills in 0');
  // A secret with a value is shared only after a yes.
  await page.getByTestId('share-var-include-apiToken').click();
  await expect(page.getByText('Share a secret value?')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).last().click();
  await expect(page.getByTestId('share-var-include-apiToken')).not.toBeChecked();

  const created = page.waitForResponse(r => /\/api\/share\/collection\/[^/]+$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('share-link-generate-btn').click();
  const body = (await created).request().postDataJSON();
  expect(body.expiresInDays).toBe(30);
  expect(body.label).toBe('for QA');
  expect(body.variables.allowSecretKeys).toEqual([]);
  await expect(page.getByTestId('share-link-code')).toBeVisible();
  await page.getByTestId('share-link-modal').getByRole('button', { name: 'Done' }).click();

  await page.getByTestId('settings-btn').click();
  await page.getByTestId('settings-tab-shared').click();
  const row = page.getByTestId('my-share-link-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Vars Shared');
  await expect(page.getByRole('dialog', { name: 'Global Settings' })).not.toContainText('qa.example.test');
  // The link is named by its note, Status says Active, and the opened column is a relative "last opened".
  await expect(row).toContainText('for QA');
  await expect(row).toContainText('Vars Shared');
  await expect(row.getByTestId('share-link-status')).toHaveText('Active');
  await expect(row).toContainText('last opened Never');
  // At 1440 and 1280 the buttons sit on one row and nothing is clipped or scrolls sideways.
  for (const width of [1440, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await row.evaluate((tr) => {
      const box = tr.parentElement!.getBoundingClientRect();
      const bs = [...tr.querySelectorAll('button')];
      const tops = new Set(bs.map(b => Math.round(b.getBoundingClientRect().top)));
      const clipped = bs.filter(b => b.scrollWidth > b.clientWidth || b.getBoundingClientRect().right > box.right + 0.5).map(b => b.textContent);
      return { rows: tops.size, clipped, scrolls: tr.parentElement!.scrollWidth > tr.parentElement!.clientWidth };
    });
    expect(layout, `at ${width}px`).toEqual({ rows: 1, clipped: [], scrolls: false });
  }
  await row.getByTestId('my-share-link-revoke').click();
  // The confirmation names the note, the collection and the expiry, not only the last characters.
  await expect(page.getByText('Revoke “for QA”?')).toBeVisible();
  await expect(page.getByText(/The link “for QA” for “Vars Shared” \(expires .*ending …/)).toBeVisible();
  await page.getByRole('button', { name: 'Revoke link', exact: true }).last().click();
  await expect(page.getByTestId('my-share-links-empty')).toBeVisible();
});

test.describe('[SHARE-ux] creator dialog and link lists', () => {
  // wrong codes on purpose: the lock needs three of them
  test.use({ allowFpErrors: [/status code 40[134]|status code 423|responded (40[134]|423)/] });

  test('the code is a checkbox that starts checked; unchecking warns and makes a link with no code; Generate stays in view with a long environment; the revoke confirm names the note', async ({ page }) => {
    await registerUser(page, 'shareux');
    await page.setViewportSize({ width: 1440, height: 900 });
    const wsId = (await (await page.request.get('/api/workspaces')).json())[0]._id as string;
    await page.request.post(`/api/workspaces/${wsId}/environments`, {
      headers: { origin: new URL(page.url()).origin },
      data: { name: 'QA', variables: ['baseUrl', 'plan', 'region', 'tenant', 'user', 'locale'].map(k => ({ key: k, initialValue: k + '-v', currentValue: '', enabled: true })) },
    });
    await createCollectionUi(page, 'UxShared');
    await openNodeMenu(page, 'UxShared');
    await page.getByTestId('action-menu-share').click();

    const code = page.getByTestId('share-link-require-code');
    await expect(code).toBeChecked();
    await expect(page.getByTestId('share-code-hint')).toContainText('3 wrong codes lock the link');
    await page.getByTestId('share-vars-environment').click();
    await page.getByTestId('share-env-select').selectOption({ label: 'QA' });
    await expect(page.getByTestId('share-var-row')).toHaveCount(6);
    // The footer is outside the scroller: Generate is on screen without scrolling.
    await expect(page.getByTestId('share-link-generate-btn')).toBeInViewport();
    await expect(page.getByTestId('share-var-value-baseUrl')).toHaveValue('baseUrl-v'); // initial value used (current is empty)

    await code.uncheck();
    await expect(page.getByTestId('share-code-hint')).toContainText('Anyone who has the link can open it');
    await expect(page.getByTestId('share-code-hint')).toHaveClass(/text-delete/);
    await expect(page.getByTestId('share-link-code-input')).toHaveCount(0);
    await code.check();
    await page.getByTestId('share-label').fill('Signup flow for Acme');
    await page.getByTestId('share-link-generate-btn').click();
    await expect(page.getByTestId('share-link-code')).toHaveText(/^\d{6}$/);
    // No one-click revoke beside Done; the way out is Active links, and its confirm names the link.
    await expect(page.getByTestId('share-link-revoke-btn')).toHaveCount(0);
    await page.getByTestId('share-result-active-links').click();
    await page.getByTestId('share-link-existing-revoke').click();
    await expect(page.getByText('Revoke “Signup flow for Acme”?')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).last().click();
  });

  test('a locked link shows a red "1 locked" badge; Unlock and New code answer in the row', async ({ page, browser }) => {
    await registerUser(page, 'shareux2');
    await createCollectionUi(page, 'LockedCol');
    await openNodeMenu(page, 'LockedCol');
    await page.getByTestId('action-menu-share').click();
    await page.getByTestId('share-link-generate-btn').click();
    const shortId = new URL(await page.getByTestId('share-link-result').inputValue()).pathname.split('/').pop()!;
    await page.getByTestId('share-link-modal').getByRole('button', { name: 'Done' }).click();
    const anon = await pwRequest.newContext({ baseURL: API_URL });
    for (const c of ['x1', 'x2', 'x3']) await anon.post(`/api/share/${shortId}/unlock`, { data: { code: c } });

    await openNodeMenu(page, 'LockedCol');
    await page.getByTestId('action-menu-share').click();
    await expect(page.getByTestId('share-active-locked')).toHaveText('1 locked');
    await page.getByTestId('share-tab-active').click();
    await page.getByTestId('share-link-existing-unlock').click();
    await expect(page.getByTestId('share-link-existing-unlocked-note')).toHaveText('Unlocked. The current code works again; 3 tries.');
    await page.getByTestId('share-link-existing-new-code').click();
    await expect(page.getByTestId('share-link-existing-new-code-value')).toContainText('The old code no longer works.');
    await anon.dispose();
  });
});

test('[SHARE-asked] the creator summary counts variables the requests use but the creator left out, like the recipient sees', async ({ page }) => {
  await registerUser(page, 'shareasked');
  const ws = (await (await page.request.get('/api/workspaces')).json()).find((w: any) => w.isPersonal);
  const wsId = ws._id ?? ws.id;
  const col = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Counts' } })).json();
  expect((await page.request.post(`/api/collections/${col._id ?? col.id}/requests`, { data: { name: 'R', method: 'GET', url: '{{baseUrl}}/x?p={{plan}}&k={{apiKey}}' } })).ok()).toBeTruthy();
  await page.reload();
  await openNodeMenu(page, 'Counts');
  await page.getByTestId('action-menu-share').click();
  await page.getByTestId('share-vars-custom').check();
  await page.getByTestId('share-var-new').fill('baseUrl');
  await page.getByTestId('share-var-new').press('Enter');
  await page.getByTestId('share-var-value-baseUrl').fill('https://qa.example.test');
  // plan and apiKey are used by the request but not shared: the recipient fills them in.
  await expect(page.getByTestId('share-vars-summary')).toHaveText('Shares 1 value · Recipient fills in 2 (2 not shared)');
});

test('[SHARE-labels] the value choices say what they do, and the dialog links to every public link', async ({ page }) => {
  await registerUser(page, 'sharelabels');
  await createCollectionUi(page, 'Labels');
  await openNodeMenu(page, 'Labels');
  await page.getByTestId('action-menu-share').click();
  const modal = page.getByTestId('share-link-modal');
  await expect(modal.getByLabel(/Don't share any values/)).toBeChecked();
  await expect(modal).toContainText('The recipient fills in every variable.');
  await expect(modal.getByLabel(/Copy from an environment/)).toBeVisible();
  await expect(modal.getByLabel(/Choose values myself/)).toBeVisible();
  await expect(modal).not.toContainText('Start empty');
  await page.getByTestId('share-see-all-links').click();
  await expect(modal).toHaveCount(0);
  await expect(page.getByTestId('settings-tab-shared')).toHaveAttribute('aria-selected', 'true');
});

test('[SHARE-mobile-link] on a phone the generated link wraps, so its start is not clipped', async ({ page }) => {
  await registerUser(page, 'sharemob');
  await createCollectionUi(page, 'Mobile Link');
  await openNodeMenu(page, 'Mobile Link');
  await page.getByTestId('action-menu-share').click();
  await page.setViewportSize({ width: 375, height: 800 }); // the dialog re-lays out as a phone sheet
  await page.getByTestId('share-link-generate-btn').click();
  const box = page.getByTestId('share-link-result');
  await expect(box).toBeVisible();
  const fit = await box.evaluate((el: HTMLTextAreaElement) => ({ across: el.scrollWidth <= el.clientWidth, down: el.scrollHeight <= el.clientHeight, top: el.scrollTop }));
  expect(fit).toEqual({ across: true, down: true, top: 0 });
  expect(await box.inputValue()).toContain('/share/');
});
