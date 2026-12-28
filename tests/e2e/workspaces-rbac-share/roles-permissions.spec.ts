import { test, expect, type Page } from '../fixtures';
import { loginUi, pickOption, selectWorkspace, activeWorkspaceId, expectWorkspaceListed, openNodeMenu, registerUser, createCollectionUi, addViaMenu, startNewRequest, openNewWorkspace, apiAs, apiAsAdmin, expandNode, acceptInvites } from '../helpers';
import { makeUser, makeWorkspace } from './invite-helpers';
/** Serve the tree as if the caller had `role` on every collection (each collection's own role wins over the workspace's). */
async function fakeCollectionRole(page: Page, role: string) {
  await page.route(/\/api\/workspaces\/[^/]+\/(tree|collections)(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const headers = { ...route.request().headers() };
    delete headers['if-none-match'];
    const res = await route.fetch({ headers }).catch(() => null);
    const body = await res?.json().catch(() => null);
    if (!res || !body) return; // the test ended while the tree was loading: nobody waits for it
    const mark = (list: any) => (Array.isArray(list) ? list.map((c: any) => ({ ...c, myRole: role })) : list);
    await route.fulfill({ response: res, json: Array.isArray(body) ? mark(body) : { ...body, collections: mark(body.collections) } });
  });
}

test.describe('RBAC Roles', () => {
  test('Viewer cannot edit, Editor can edit', async ({ browser }) => {
    const timestamp = Date.now();
    const contextA = await browser.newContext();
    const pageA = await contextA.newPage();

    const contextB = await browser.newContext();
    const pageB = await contextB.newPage();

    // User A and User B register
    const userAEmail = await registerUser(pageA, 'user_a', 'User A');
    const userBEmail = await registerUser(pageB, 'user_b', 'User B');

    // User A Creates Workspace (custom in-app modal, not a native dialog)
    const wsName = `RBAC WS ${timestamp}`;
    await openNewWorkspace(pageA);
    await pageA.getByTestId('prompt-input').fill(wsName);
    await pageA.getByTestId('prompt-submit').click();
    await expectWorkspaceListed(pageA, wsName);
    const workspaceId = await activeWorkspaceId(pageA);

    // User A creates a collection first — the Save modal itself can't create
    // one (its "Save to..." list just says "No collections found" when
    // empty and the submit button stays disabled).
    await pageA.getByTestId('new-collection-empty-btn').click();
    await pageA.getByTestId('prompt-input').fill('Col 1');
    await pageA.getByTestId('prompt-input').press('Enter');
    await expect(pageA.getByTestId('node-Col 1')).toBeVisible();

    // User A creates a request and saves it into that collection
    await pageA.getByTestId('new-tab-btn').click();
    await pageA.getByTestId('request-url-input').fill('https://example.com');
    await pageA.getByTestId('request-save-btn').click();
    await pageA.getByTestId('save-req-name-input').fill('Test Request');
    await pageA.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: 'Col 1', exact: true }).click(); // nothing is preselected (EXPLORE-R3-SAVEPICK)
    await pageA.getByTestId('save-req-submit-btn').click();
    await expect(pageA.getByTestId('save-req-name-input')).toBeHidden();
    // Save opens the target collection. A click on the row toggles it shut.
    await expect(pageA.getByTestId('node-Test Request')).toBeVisible();

    // User A invites User B as Viewer
    await pageA.getByTestId('workspace-settings-btn').click();
    await pageA.getByTestId('workspace-members-tab').click();
    // [SEC-M3] Where the Viewer role is given.
    await expect(pageA.getByTestId('members-access-note')).toContainText('Viewers can see passwords and tokens saved in requests. Keep secrets in secret variables.');
    await pageA.getByTestId('user-autocomplete-input').fill(userBEmail);
    await pickOption(pageA, 'workspace-invite-role', { value: 'viewer' });
    await pageA.getByTestId('workspace-invite-btn').click();
    // The row is pending until the invitee accepts (security plan L13); they do so through the API below.
    await expect(pageA.getByTestId('invite-email').filter({ hasText: userBEmail }).or(pageA.getByTestId('member-email').filter({ hasText: userBEmail })).first()).toBeVisible();
    await acceptInvites(pageB.request);
    await pageA.getByTestId('close-workspace-modal').click();

    // User B refreshes and switches to workspace
    await pageB.reload();
    await selectWorkspace(pageB, workspaceId);
    await expectWorkspaceListed(pageB, wsName);

    // User B opens the request. A fresh page load starts every collection
    // collapsed, so it has to be expanded before its request is in the DOM.
    await expect(pageB.getByTestId('node-Col 1')).toBeVisible();
    await expandNode(pageB, 'Col 1');
    await pageB.getByTestId('node-Test Request').click();

    // User B verifies Save button is not visible (viewers can't edit)
    await expect(pageB.getByTestId('request-save-btn')).not.toBeVisible();

    // User A changes role to Editor
    await pageA.getByTestId('workspace-settings-btn').click();
    await pageA.getByTestId('workspace-members-tab').click();
    const row = pageA.locator('[data-testid="member-row"]', { has: pageA.locator(`[data-testid="member-email"]:has-text("${userBEmail}")`) });
    const roleUpdated = pageA.waitForResponse(
      (r) => r.url().includes('/members/') && r.request().method() === 'PUT' && r.ok(),
    );
    await pickOption(pageA, row.locator('[data-testid="member-role-select"]'), 'Editor');
    await roleUpdated;
    await pageA.getByTestId('close-workspace-modal').click();

    // User B reloads
    await pageB.reload();
    await selectWorkspace(pageB, workspaceId);
    await expect(pageB.getByTestId('node-Col 1')).toBeVisible();
    await expandNode(pageB, 'Col 1');
    await pageB.getByTestId('node-Test Request').click();

    // User B should now see the Save button
    await expect(pageB.getByTestId('request-save-btn')).toBeVisible();
  });
});

test.describe('viewer UI after reload', () => {
  // page.reload() aborts in-flight requests; Electron reports "AbortError: The connection was closed"
  test.use({ allowFpErrors: [/AbortError/] });

  // QA-47: a viewer saw an editable request editor with no hint that it is read-only.
  test('a viewer may change a request, nothing is saved, and one line says so (UX-G5)', async ({ page }) => {
    await registerUser(page, 'qa47');
    await createCollectionUi(page, 'QA47 Col');
    await addViaMenu(page, 'QA47 Col', 'new-request', 'QA47 Req');

    // Serve the workspace list as if this user were only a viewer of it.
    await page.route(/\/api\/workspaces$/, async (route) => {
      const res = await route.fetch();
      const list = await res.json();
      await route.fulfill({ response: res, json: list.map((w: any) => ({ ...w, myRole: 'viewer' })) });
    });
    await fakeCollectionRole(page, 'viewer');
    await page.reload();
    await expandNode(page, 'QA47 Col');
    await page.getByTestId('node-QA47 Req').click();

    await expect(page.getByTestId('view-only-note')).toHaveText('View only: your changes are not saved.');
    await expect(page.getByTestId('crumb-view-only')).toHaveCount(0);
    const url = page.getByTestId('request-url-input');
    const before = await url.inputValue();
    await url.fill('https://viewer.example.test/mine');
    await page.getByTestId('method-select').selectOption('PATCH');
    await expect(page.getByTestId('request-save-btn')).toHaveCount(0);
    await expect(page.getByTestId('unsaved-label')).toHaveCount(0);
    await page.reload();
    await expect(url).toHaveValue(before);
    await expect(page.getByTestId('method-select')).toHaveValue('GET');
  });

  // EXPLORE-R3-VIEWER-SCRATCH: a viewer's new (unsaved) request tab had a read-only URL box, so the ad-hoc request the
  // note promised could not be typed or sent. Only saving into the workspace is not theirs to do.
  test('a viewer can type and edit an unsaved new request tab', async ({ page }) => {
    await registerUser(page, 'r3scratch');
    await page.route(/\/api\/workspaces$/, async (route) => {
      const res = await route.fetch();
      const list = await res.json();
      await route.fulfill({ response: res, json: list.map((w: any) => ({ ...w, myRole: 'viewer' })) });
    });
    await page.reload();
    await page.getByTestId('new-tab-btn').click();
    const url = page.getByTestId('request-url-input');
    await expect(url).not.toHaveAttribute('readonly', '');
    await url.click();
    await page.keyboard.type('https://example.test/ping');
    await expect(url).toContainText('https://example.test/ping');
    await expect(page.getByTestId('view-only-note')).toHaveCount(0);
    await expect(page.getByTestId('request-send-btn')).toBeEnabled();
  });

  // UX P3: a viewer's environment values and checkboxes looked editable.
  test('a viewer sees environment values read-only, checkboxes disabled, and a "View only" note', async ({ page }) => {
    await registerUser(page, 'envview');
    const wsList = await (await page.request.get('/api/workspaces')).json();
    const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
    expect((await page.request.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Staging', variables: [{ key: 'baseUrl', value: 'https://s.test', enabled: true }] } })).ok()).toBeTruthy();
    await page.route(/\/api\/workspaces$/, async (route) => {
      const res = await route.fetch();
      const list = await res.json();
      await route.fulfill({ response: res, json: list.map((w: any) => ({ ...w, myRole: 'viewer' })) });
    });
    await page.reload();
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('env-node-Staging').click();
    await expect(page.getByTestId('env-view-only')).toHaveText('View only');
    for (const id of ['env-var-key-0', 'env-var-initial-0', 'env-var-current-0']) await expect(page.getByTestId(id)).toHaveAttribute('readonly', '');
    await expect(page.getByRole('checkbox', { name: 'Enable baseUrl' })).toBeDisabled();
    await expect(page.getByRole('switch', { name: 'Mask value of baseUrl' })).toBeDisabled();
  });

  test('[UX-J2] a viewer sees a collection\'s settings read-only: no Save, a "View only" mark', async ({ page }) => {
    await registerUser(page, 'colview');
    await createCollectionUi(page, 'J2 Col');
    const wsList = await (await page.request.get('/api/workspaces')).json();
    const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
    const env = await (await page.request.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'J2 Env', variables: [] } })).json();
    const tree = await (await page.request.get(`/api/workspaces/${wsId}/tree`)).json();
    const colId = tree.collections.find((c: any) => c.name === 'J2 Col')._id;
    expect((await page.request.put(`/api/collections/${colId}/environments`, { data: { environmentIds: [env._id] } })).ok()).toBeTruthy();
    await page.route(/\/api\/workspaces$/, async (route) => {
      const res = await route.fetch();
      const list = await res.json();
      await route.fulfill({ response: res, json: list.map((w: any) => ({ ...w, myRole: 'viewer' })) });
    });
    await fakeCollectionRole(page, 'viewer');
    await page.reload();
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('env-node-J2 Env').click();
    await page.getByTestId(`env-attached-col-${colId}`).click();
    const dialog = page.getByRole('dialog', { name: 'Settings: J2 Col' });
    await expect(dialog.getByTestId('group-view-only')).toHaveText('View only');
    await expect(dialog.getByTestId('group-edit-save-btn')).toHaveCount(0);
    await dialog.getByTestId('group-edit-auth-tab').click();
    await expect(dialog.getByTestId('group-auth-editor').locator('fieldset')).toHaveAttribute('disabled', ''); // toBeDisabled ignores a fieldset
    await dialog.getByTestId('group-edit-variables-tab').click();
    await expect(dialog.getByTestId('group-add-var-btn')).toHaveCount(0);
  });

  // [UI-Q6] a viewer with no request open is not offered "Create a Request".
  test('[UI-Q6] viewer empty state hides the Create a Request button', async ({ page }) => {
    await registerUser(page, 'q6');
    await page.route(/\/api\/workspaces$/, async (route) => {
      const res = await route.fetch();
      const list = await res.json();
      await route.fulfill({ response: res, json: list.map((w: any) => ({ ...w, myRole: 'viewer' })) });
    });
    await page.reload();
    await expect(page.getByTestId('viewer-empty-hint')).toBeVisible();
    await expect(page.getByTestId('create-request-btn')).toHaveCount(0);
  });
});

test.describe('Permission toast', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  // distinctly from a 401 (not logged in at all). Previously a 403 fell
  // through the axios interceptor silently — the action just didn't happen
  // and the UI said nothing. CollectionExplorer never hides the rename
  // action based on role (there is no client-side role check there at all —
  // verified: `grep -n "myRole\|canEdit" CollectionExplorer.tsx` returns
  // nothing), so a viewer really can reach a PUT the server will 403 — this
  // isn't a synthetic scenario.
  test('a viewer attempting an editor-only action sees an explicit permission message', async ({ browser }) => {
    const contextOwner = await browser.newContext();
    const contextViewer = await browser.newContext();
    const pageOwner = await contextOwner.newPage();
    const pageViewer = await contextViewer.newPage();

    const timestamp = Date.now();
    const viewerName = `Viewer${timestamp}`;

    await registerUser(pageOwner, 'owner', 'Owner');
    const viewerEmail = await registerUser(pageViewer, 'viewer', viewerName);

    // Owner creates a workspace and a collection, invites the viewer as viewer.
    const wsName = `Perm WS ${timestamp}`;
    await openNewWorkspace(pageOwner);
    await pageOwner.getByTestId('prompt-input').fill(wsName);
    await pageOwner.getByTestId('prompt-submit').click();
    await expectWorkspaceListed(pageOwner, wsName);

    await pageOwner.getByTestId('new-collection-empty-btn').click();
    await pageOwner.getByTestId('prompt-input').fill('Perm Collection');
    await pageOwner.getByTestId('prompt-input').press('Enter');
    await expect(pageOwner.getByTestId('node-Perm Collection').first()).toBeVisible();

    await pageOwner.getByTestId('workspace-settings-btn').click();
    await pageOwner.getByTestId('workspace-members-tab').click();
    await pageOwner.getByTestId('user-autocomplete-input').fill(viewerEmail);
    await pageOwner.getByTestId('workspace-invite-btn').click();
    // The row is pending until the invitee accepts (security plan L13); they do so through the API below.
    await expect(pageOwner.getByTestId('invite-email').filter({ hasText: viewerEmail }).or(pageOwner.getByTestId('member-email').filter({ hasText: viewerEmail })).first()).toBeVisible();
    await acceptInvites(pageViewer.request);
    await pageOwner.getByTestId('close-workspace-modal').click();

    // The UI now hides editor-only actions from viewers, so to still exercise the
    // server's 403 handling, make the client believe the viewer is an editor.
    await pageViewer.route('**/api/workspaces', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const resp = await route.fetch();
      const list = await resp.json();
      await route.fulfill({ response: resp, json: Array.isArray(list) ? list.map((w: any) => ({ ...w, myRole: 'editor' })) : list });
    });
    await fakeCollectionRole(pageViewer, 'editor');
    // Viewer switches into the workspace.
    await pageViewer.reload();
    await expectWorkspaceListed(pageViewer, wsName);
    // CollectionExplorer's `useEffect(() => fetchCollectionsData(activeWorkspace._id), [activeWorkspace?._id])`
    // fires once on mount for the default workspace, and again on switch —
    // fetchCollectionsData applies whichever response lands last with no
    // guard against a stale one overwriting a fresher one. Selecting the
    // target workspace before the mount fetch has settled lets the two race,
    // and the app's own default (workspaces[0]) losing the race silently
    // clobbers "Perm WS" with an unrelated empty workspace's data — a real,
    // separate bug (not fixed here). Wait for the mount fetch's own settle
    // signal first so there is only ever one fetch in flight at a time.
    await expect(pageViewer.getByText(/no collections yet/i).or(pageViewer.getByTestId('node-container').first())).toBeVisible();
    await selectWorkspace(pageViewer, { label: wsName });
    await expect(pageViewer.getByTestId('node-Perm Collection').first()).toBeVisible();

    // Viewer right-clicks the collection and renames it — the UI never hides
    // this for a viewer; the server is the only thing that says no.
    await pageViewer.getByTestId('node-Perm Collection').first().click({ button: 'right' });
    await pageViewer.getByTestId('context-menu-item').filter({ hasText: 'Rename' }).click();
    await pageViewer.locator('input').last().fill('Renamed By Viewer');
    await pageViewer.keyboard.press('Enter');

    await expect(pageViewer.getByTestId('toast-error')).toBeVisible({ timeout: 5000 });
    // The server's 403 "Requires editor role (your role: viewer)" is shown in plain language (R4-LIMITED-TOAST).
    await expect(pageViewer.getByTestId('toast-error')).toContainText("You are a viewer here, so you can't do this.");

    await contextOwner.close();
    await contextViewer.close();
  });
});

test.describe('Viewer fork offer', () => {
  const ts = Date.now();

  async function register(page: Page, name: string, email: string) {
    await registerUser(page, 'reg', name, email);
  }

  test('a viewer pressing Ctrl+S is offered a copy into their own workspace', async ({ browser }) => {
    const ownerCtx = await browser.newContext();
    const owner = await ownerCtx.newPage();
    await register(owner, 'Fork Owner', `forkowner_${ts}@example.com`);
    const workspaceId = await activeWorkspaceId(owner);

    await owner.getByTestId('new-collection-empty-btn').click();
    await owner.getByTestId('prompt-input').fill('Viewer Collection');
    await owner.getByTestId('prompt-input').press('Enter');
    const col = owner.locator('[data-testid="node-container"]', { has: owner.getByTestId('node-Viewer Collection') });
    await expect(col).toBeVisible();
    await col.hover();
    await startNewRequest(owner, col);
    await owner.getByTestId('prompt-input').fill('Viewer Request');
    await owner.getByTestId('prompt-input').press('Enter');
    await expect(owner.getByTestId('node-Viewer Request')).toBeVisible();

    const viewerEmail = `forkviewer_${ts}@example.com`;
    const viewerCtx = await browser.newContext();
    const viewer = await viewerCtx.newPage();
    await register(viewer, 'Fork Viewer', viewerEmail);

    await owner.getByTestId('workspace-settings-btn').click();
    await owner.getByTestId('workspace-members-tab').click();
    await owner.getByTestId('user-autocomplete-input').fill(viewerEmail);
    await pickOption(owner, 'workspace-invite-role', { value: 'viewer' });
    await owner.getByTestId('workspace-invite-btn').click();
    // The row is pending until the invitee accepts (security plan L13); they do so through the API below.
    await expect(owner.getByTestId('invite-email').filter({ hasText: viewerEmail }).or(owner.getByTestId('member-email').filter({ hasText: viewerEmail })).first()).toBeVisible();
    await acceptInvites(viewer.request);
    await owner.getByTestId('close-workspace-modal').click();

    await viewer.reload();
    await selectWorkspace(viewer, workspaceId);
    await expect(viewer.getByTestId('node-Viewer Collection')).toBeVisible();
    await viewer.getByTestId('node-Viewer Collection').click();
    await viewer.getByTestId('node-Viewer Request').click();

    // Viewers get no Save button at all, so the shortcut is the only route
    // into this modal.
    await expect(viewer.getByTestId('request-save-btn')).toBeHidden();
    await viewer.keyboard.press('Control+s');

    const modal = viewer.getByTestId('viewer-fork-modal');
    await expect(modal).toBeVisible();
    // UX-G4: a real dialog, with plain words, that Escape closes.
    await expect(viewer.getByRole('dialog', { name: 'You can only view this request' })).toContainText('You can only view this workspace. Copy this request to your own workspace?');
    await viewer.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await viewer.keyboard.press('Control+s');

    // Cancel leaves everything alone.
    await viewer.getByTestId('viewer-fork-cancel').click();
    await expect(modal).toBeHidden();

    // Accepting hands over to the Copy to Workspace modal, pre-set to this
    // request.
    await viewer.keyboard.press('Control+s');
    await viewer.getByTestId('viewer-fork-copy').click();
    await expect(viewer.getByTestId('copy-to-workspace-modal')).toBeVisible();
    await expect(viewer.getByTestId('copy-target-collection-select')).toBeVisible();

    await ownerCtx.close();
    await viewerCtx.close();
  });
});

test.describe('Viewer demotion and tree menu', () => {
  const menuItem = (page: Page, re: RegExp) => page.locator('[data-testid^="action-menu-"]', { hasText: re }).first();

  test.describe('tree menu for a viewer', () => {
    test.use({ allowFpErrors: [/Network Error/] });

    test('[C1.8] a viewer is not offered editing actions in the tree menu', async ({ page }) => {
      const owner = await makeUser('c18o');
      const viewerEmail = await registerUser(page, 'c18v');
      const wsId = await makeWorkspace(owner.ctx);
      expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: viewerEmail, role: 'viewer' } })).status()).toBe(201);
      await acceptInvites(page.request);
      await owner.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'ViewerCol' } });
      // UX P1-3: a WSDL collection: no Refresh WSDL… for a viewer either.
      const wsdl = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:v" targetNamespace="urn:v" name="ViewerWsdl">
        <wsdl:types><xs:schema targetNamespace="urn:v"><xs:element name="Ping" type="xs:string"/></xs:schema></wsdl:types>
        <wsdl:message name="In"><wsdl:part name="p" element="q:Ping"/></wsdl:message>
        <wsdl:portType name="PT"><wsdl:operation name="Ping"><wsdl:input message="q:In"/></wsdl:operation></wsdl:portType>
        <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="Ping"><soap:operation soapAction="urn:Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
        <wsdl:service name="S"><wsdl:port name="P" binding="q:B"><soap:address location="http://v.test/s"/></wsdl:port></wsdl:service></wsdl:definitions>`;
      expect((await owner.ctx.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files: [{ id: 'f0', name: 'v.wsdl', content: wsdl }] } })).ok()).toBeTruthy();
      await page.reload();
      await selectWorkspace(page, wsId);
      await expect(page.getByTestId('node-ViewerCol')).toBeVisible();
      await openNodeMenu(page, 'ViewerCol');
      for (const re of [/new request/i, /new folder/i, /rename/i, /delete/i, /duplicate/i]) {
        await expect(menuItem(page, re), String(re)).toHaveCount(0);
      }
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('node-ViewerWsdl')).toBeVisible();
      await page.getByTestId('node-ViewerWsdl').click();
      await openNodeMenu(page, 'ViewerWsdl');
      await expect(menuItem(page, /new folder/i)).toHaveCount(0);
      await expect(menuItem(page, /refresh wsdl/i)).toHaveCount(0);
      await expect(menuItem(page, /run collection/i)).toHaveCount(1);
    });

    test('a viewer has no find and replace entry point: tree menu, editor, Ctrl+K', async ({ page }) => {
      const owner = await makeUser('fro');
      const viewerEmail = await registerUser(page, 'frv');
      const wsId = await makeWorkspace(owner.ctx);
      await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: viewerEmail, role: 'viewer' } });
      await acceptInvites(page.request);
      const col = await (await owner.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'NoFrCol' } })).json();
      await owner.ctx.post(`/api/collections/${col._id}/requests`, { data: { name: 'NoFrReq', method: 'GET', url: 'http://x.test' } });
      await page.reload();
      await selectWorkspace(page, wsId);
      await page.getByTestId('node-NoFrCol').click();
      await page.getByTestId('node-NoFrReq').click();
      await expect(page.getByTestId('view-only-note')).toBeVisible();
      await expect(page.getByTestId('bulk-edit-link')).toHaveCount(0);
      await expect(page.getByTestId('url-find-replace')).toHaveCount(0);
      await openNodeMenu(page, 'NoFrCol');
      await expect(menuItem(page, /run collection/i)).toHaveCount(1);
      await expect(page.getByTestId('context-menu-find-replace')).toHaveCount(0);
      await expect(page.getByTestId('context-menu-bulk-edit')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Control+k');
      const search = page.getByRole('dialog', { name: 'Global search' });
      await search.getByRole('combobox').fill('NoFrCol');
      await expect(search.getByRole('option', { name: 'collection: NoFrCol' })).toBeVisible();
      await expect(search.getByTestId('gs-action')).toHaveCount(0);
    });
  });

  test.describe('API', () => {
    // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
    test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

    test('[D6.2] after a viewer-demotion, writes answer 403 immediately', async () => {
      const owner = await makeUser('d62o');
      const member = await makeUser('d62m');
      const wsId = await makeWorkspace(owner.ctx);
      await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: member.email, role: 'editor' } });
      await acceptInvites(member.ctx);
      const col = await (await owner.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C' } })).json();
      const colId = col.id ?? col._id;
      expect((await member.ctx.post(`/api/collections/${colId}/requests`, { data: { name: 'ok', method: 'GET', url: 'http://x' } })).status()).toBe(201);
      await owner.ctx.put(`/api/workspaces/${wsId}/members/${member.id}`, { data: { role: 'viewer' } });
      expect((await member.ctx.post(`/api/collections/${colId}/requests`, { data: { name: 'no', method: 'GET', url: 'http://x' } })).status()).toBe(403);
    });

    test('a viewer cannot preview or apply find and replace', async () => {
      const owner = await makeUser('frapio');
      const member = await makeUser('frapim');
      const wsId = await makeWorkspace(owner.ctx);
      await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: member.email, role: 'viewer' } });
      await acceptInvites(member.ctx);
      const col = await (await owner.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C' } })).json();
      const preview = await member.ctx.post(`/api/collections/${col._id}/find-replace/preview`, { data: { target: 'all', op: { kind: 'text', find: 'a', replace: 'b', matchCase: false, wholeWord: false, regex: false } } });
      expect(preview.status()).toBe(403);
      expect((await member.ctx.post(`/api/collections/${col._id}/find-replace/apply`, { data: { previewId: 'x' } })).status()).toBe(403);
    });
  });
});

// ── SEC03 (moved from sec-sec03.spec.ts) ──
{
  // SEC03: GET /api/collections/:collectionId/requests?folderId=X never checked that folder X
  // belongs to the collection, so a viewer of their own collection could read another workspace's requests.
  test.describe('SEC03: request listing of a folder from another collection', () => {
    test.use({ allowFpErrors: [/status code 404/] });

    const idOf = (o: any) => (o.id ?? o._id) as string;

    async function personalCollection(prefix: string) {
      const u = await makeUser(prefix);
      const wsList = await (await u.ctx.get('/api/workspaces')).json();
      const ws = wsList.find((w: any) => w.isPersonal) ?? wsList[0];
      const col = await (await u.ctx.post(`/api/workspaces/${idOf(ws)}/collections`, { data: { name: `${prefix} col` } })).json();
      return { ...u, colId: idOf(col) };
    }

    test('a folder id from another workspace answers 404 and leaks no request or token', async () => {
      const a = await personalCollection('sec03a');
      const b = await personalCollection('sec03b');

      const folder = await (await b.ctx.post(`/api/collections/${b.colId}/folders`, { data: { name: 'B secret folder' } })).json();
      const secretReq = await b.ctx.post(`/api/collections/${b.colId}/requests`, {
        data: { name: 'B secret', method: 'GET', url: 'http://x.test/?token=SEC03SECRETTOKEN', folderId: idOf(folder) },
      });
      expect(secretReq.ok(), await secretReq.text()).toBeTruthy();

      const res = await a.ctx.get(`/api/collections/${a.colId}/requests`, { params: { folderId: idOf(folder) } });
      expect(res.status()).toBe(404);
      expect(await res.text()).not.toContain('SEC03SECRETTOKEN');
    });

    test('the owner still lists requests of their own folder', async () => {
      const b = await personalCollection('sec03ok');
      const folder = await (await b.ctx.post(`/api/collections/${b.colId}/folders`, { data: { name: 'B folder' } })).json();
      const req = await (await b.ctx.post(`/api/collections/${b.colId}/requests`, {
        data: { name: 'B own', method: 'GET', url: 'http://x.test/own', folderId: idOf(folder) },
      })).json();

      const res = await b.ctx.get(`/api/collections/${b.colId}/requests`, { params: { folderId: idOf(folder) } });
      expect(res.status()).toBe(200);
      const ids = (await res.json()).map((r: any) => idOf(r));
      expect(ids).toContain(idOf(req));
    });
  });
}

test.describe('[SCRIPT-HOSTS] viewer', () => {
test.use({ allowFpErrors: [/(POST|DELETE) \/api\/workspaces\/.+\/script-hosts.* responded 403/] });
test('[SCRIPT-HOSTS] a viewer sees the allowed hosts read-only and the server refuses their changes; only owner and admin can add, an editor can remove', async ({ page }) => {
  const viewerEmail = await registerUser(page, 'hosts_viewer', 'Hosts Viewer');
  const owner = await makeUser('hosts_owner');
  const editor = await makeUser('hosts_editor');
  const wsId = await makeWorkspace(owner.ctx, `Hosts WS ${Date.now()}`);
  expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: viewerEmail, role: 'viewer' } })).status()).toBe(201);
  expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: editor.email, role: 'editor' } })).status()).toBe(201);
  await acceptInvites(page.request);
  await acceptInvites(editor.ctx);
  const added = await owner.ctx.post(`/api/workspaces/${wsId}/script-hosts`, { data: { host: 'owner-added.test' } });
  expect(added.status()).toBe(201);
  const hostId = (await added.json()).id;

  await page.reload();
  await selectWorkspace(page, wsId);
  await page.getByTestId('workspace-settings-btn').click();
  await page.getByTestId('workspace-script-hosts-tab').click();
  await expect(page.getByTestId('script-host-row').filter({ hasText: 'owner-added.test' })).toBeVisible();
  await expect(page.getByTestId('script-hosts-readonly')).toBeVisible();
  await expect(page.getByTestId('script-host-add')).toHaveCount(0);
  await expect(page.getByTestId('script-host-remove')).toHaveCount(0);

  expect((await page.request.post(`/api/workspaces/${wsId}/script-hosts`, { data: { host: 'viewer-added.test' } })).status()).toBe(403);
  expect((await page.request.delete(`/api/workspaces/${wsId}/script-hosts/${hostId}`)).status()).toBe(403);
  expect((await editor.ctx.post(`/api/workspaces/${wsId}/script-hosts`, { data: { host: 'editor-added.test' } })).status()).toBe(403);
  expect((await editor.ctx.delete(`/api/workspaces/${wsId}/script-hosts/${hostId}`)).status()).toBe(200);
  const admin = await apiAsAdmin();
  expect((await admin.post(`/api/workspaces/${wsId}/script-hosts`, { data: { host: 'admin-added.test' } })).status()).toBe(201);
});
});

// COLLECTION-ACCESS (docs/plans/collection-access-spec.md): who in the workspace can open each collection.
test.describe('[COLLECTION-ACCESS] per-collection access', () => {
  // A request to a collection someone cannot open answers 404 on purpose.
  test.use({ allowFpErrors: [/status code 40[34]|responded 40[34]/] });

  test('[ACCESS-ONLY-RAISE] Share > People has no "Who can open it"; a viewer is raised to Can edit, an editor is not listed, the API refuses hiding and lowering', async ({ page }) => {
    const ownerEmail = await registerUser(page, 'ca_own', 'Dana');
    const owner = await apiAs(ownerEmail);
    const wsId = await activeWorkspaceId(page);
    const avi = await makeUser('ca_avi');
    const noa = await makeUser('ca_noa');
    for (const [u, role] of [[avi, 'editor'], [noa, 'viewer']] as const) {
      expect((await owner.post(`/api/workspaces/${wsId}/members`, { data: { email: u.email, role } })).ok()).toBeTruthy();
      await acceptInvites(u.ctx);
    }
    await createCollectionUi(page, 'Orders API');
    const col = ((await (await owner.get(`/api/workspaces/${wsId}/collections`)).json()) as any[]).find((c) => c.name === 'Orders API')._id;
    expect((await noa.ctx.put(`/api/collections/${col}`, { data: { name: 'Noa renamed' } })).status()).toBe(403);
    await openNodeMenu(page, 'Orders API');
    await page.getByTestId('action-menu-share').click();
    await expect(page.getByTestId('share-tab-people')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('share-general')).toHaveCount(0);
    await expect(page.getByTestId('share-general-listed')).toHaveCount(0);
    await expect(page.getByTestId('share-viewer-note')).toHaveText('Viewers can see passwords and tokens saved in requests. Keep secrets in secret variables.'); // [SEC-M3]
    // An editor already edits everything: typing their name says so and adds nothing.
    await page.getByTestId('share-add-input').fill(avi.email);
    await page.getByTestId('share-add-btn').click();
    await expect(page.getByTestId('share-add-error')).toContainText('can already edit every collection');
    // A viewer is raised to Can edit.
    await page.getByTestId('share-add-input').fill(noa.email);
    await page.getByTestId('share-add-role').selectOption('editor');
    await page.getByTestId('share-add-btn').click();
    await expect(page.getByTestId(`share-person-role-${noa.id}`)).toHaveValue('editor');
    await page.getByTestId('share-done').click();
    expect((await noa.ctx.put(`/api/collections/${col}`, { data: { name: 'Orders API' } })).ok()).toBeTruthy();
    await expect(page.getByTestId('col-lock-' + col)).toHaveCount(0);
    // The API refuses to hide a collection and to lower an editor.
    const hide = await owner.put(`/api/collections/${col}/access`, { data: { access: 'listed' } });
    expect(hide.status()).toBe(400);
    expect((await owner.put(`/api/collections/${col}/access/people`, { data: { userId: avi.id, role: 'viewer' } })).status()).toBe(400);
    expect((await avi.ctx.get(`/api/collections/${col}/requests`)).status()).toBe(200);
  });

  test('a Can view grant never lowers an editor; Can edit raises a viewer on one collection', async ({ page }) => {
    const owner = await makeUser('ca_own2');
    const wsId = await makeWorkspace(owner.ctx, `Access WS ${Date.now()}`);
    const email = await registerUser(page, 'ca_member', 'Avi');
    expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email, role: 'editor' } })).ok()).toBeTruthy();
    await acceptInvites(page.request);
    const me = await (await (await apiAs(email)).get('/api/auth/me')).json();
    const myId = me.user?.id ?? me.user?._id ?? me.id;
    const pay = (await (await owner.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Payments API' } })).json())._id;
    expect((await owner.ctx.post(`/api/collections/${pay}/requests`, { data: { name: 'Charge', method: 'POST', url: 'https://x.test/c' } })).ok()).toBeTruthy();
    // Lowering an editor is refused; the editor edits as before.
    expect((await owner.ctx.put(`/api/collections/${pay}/access/people`, { data: { userId: myId, role: 'viewer' } })).status()).toBe(400);

    await page.reload();
    await selectWorkspace(page, wsId);
    await expect(page.getByTestId(`col-viewonly-${pay}`)).toHaveCount(0);
    await expandNode(page, 'Payments API');
    await page.getByTestId('node-Charge').click();
    await expect(page.getByTestId('request-save-btn')).toBeVisible();

    // Workspace viewer + Can edit on one collection: that one is editable.
    expect((await owner.ctx.put(`/api/workspaces/${wsId}/members/${myId}`, { data: { role: 'viewer' } })).ok()).toBeTruthy();
    expect((await owner.ctx.put(`/api/collections/${pay}/access/people`, { data: { userId: myId, role: 'editor' } })).ok()).toBeTruthy();
    await page.reload();
    await selectWorkspace(page, wsId);
    await expect(page.getByTestId(`col-viewonly-${pay}`)).toHaveCount(0);
    await expandNode(page, 'Payments API');
    await page.getByTestId('node-Charge').click();
    await expect(page.getByTestId('request-save-btn')).toBeVisible();
    await expect(page.getByTestId('crumb-view-only')).toHaveCount(0);
  });

  test('a workspace editor with Can edit sees the People tab read-only', async ({ page }) => {
    const owner = await makeUser('ca_own3');
    const wsId = await makeWorkspace(owner.ctx, `Readonly WS ${Date.now()}`);
    const email = await registerUser(page, 'ca_editor', 'Ron');
    expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email, role: 'editor' } })).ok()).toBeTruthy();
    await acceptInvites(page.request);
    expect((await owner.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Shared API' } })).ok()).toBeTruthy();
    await page.reload();
    await selectWorkspace(page, wsId);
    await openNodeMenu(page, 'Shared API');
    await page.getByTestId('action-menu-share').click();
    await expect(page.getByTestId('share-readonly-note')).toHaveText('Only workspace owners can change who has access.');
    await expect(page.getByTestId('share-add-input')).toHaveCount(0);
    await expect(page.getByTestId('share-general')).toHaveCount(0);
  });

  test('[COLLECTION-ENV] the owner attaches environments in Edit settings; Share > People says what limited members get; a workspace viewer sees it read-only', async ({ page, browser }) => {
    const ownerEmail = await registerUser(page, 'ce_own', 'Dana');
    const owner = await apiAs(ownerEmail);
    const wsId = await activeWorkspaceId(page);
    for (const name of ['dev', 'staging']) expect((await owner.post(`/api/workspaces/${wsId}/environments`, { data: { name, variables: [{ key: 'baseUrl', value: 'https://x.test', enabled: true }] } })).ok()).toBeTruthy();
    await createCollectionUi(page, 'Orders API');
    await page.reload();
    await openNodeMenu(page, 'Orders API');
    await page.getByTestId('action-menu-share').click();
    await expect(page.getByTestId('share-env-note')).toContainText('Limited members have no environment for this collection.');
    await page.getByTestId('share-done').click();

    await openNodeMenu(page, 'Orders API');
    await page.getByTestId('action-menu-edit-settings').click();
    await page.getByTestId('group-edit-tab-Environments').click();
    await expect(page.getByTestId('col-env-empty')).toContainText('No environments attached');
    await page.getByTestId('col-env-attach-select').selectOption({ label: 'staging' });
    await page.getByTestId('col-env-attach').click();
    await page.getByTestId('col-env-attach-select').selectOption({ label: 'dev' });
    await page.getByTestId('col-env-attach').click();
    await expect(page.getByTestId('col-env-row-staging').getByTestId('col-env-default-badge')).toBeVisible();
    await page.getByTestId('col-env-make-default-dev').click();
    await expect(page.getByTestId('toast-success').filter({ hasText: 'dev is now the default for Orders API' }).first()).toBeVisible();
    await expect(page.getByTestId('col-env-row-dev').getByTestId('col-env-default-badge')).toBeVisible();
    const col = ((await (await owner.get(`/api/workspaces/${wsId}/collections`)).json()) as any[]).find((c) => c.name === 'Orders API');
    const envs = (await (await owner.get(`/api/workspaces/${wsId}/environments`)).json()) as any[];
    expect(col.environmentIds).toEqual(['dev', 'staging'].map((n) => envs.find((e) => e.name === n)._id));
    await page.keyboard.press('Escape');

    await openNodeMenu(page, 'Orders API');
    await page.getByTestId('action-menu-share').click();
    await expect(page.getByTestId('share-env-note')).toContainText('Limited members see only the environments attached to this collection: dev, staging.');
    await page.getByTestId('share-done').click();

    // A workspace viewer reads the tab but cannot change it; the server refuses too.
    const ed = await makeUser('ce_ed');
    expect((await owner.post(`/api/workspaces/${wsId}/members`, { data: { email: ed.email, role: 'viewer' } })).ok()).toBeTruthy();
    await acceptInvites(ed.ctx);
    expect((await ed.ctx.put(`/api/collections/${col._id}/environments`, { data: { environmentIds: [] } })).status()).toBe(403);
    const ectx = await browser.newContext();
    const epage = await ectx.newPage();
    await loginUi(epage, ed.email);
    await selectWorkspace(epage, wsId);
    // Edit settings is not in their menu; the environment page's "Attached to" chip opens the tab.
    await epage.getByTestId('tab-environments').click();
    await epage.getByTestId('env-node-dev').click();
    await expect(epage.getByTestId('env-attached-to')).toContainText('Orders API · default');
    await epage.getByTestId(`env-attached-col-${col._id}`).click();
    await expect(epage.getByTestId('col-env-tab')).toBeVisible();
    await expect(epage.getByTestId('col-env-readonly')).toHaveText('Only workspace editors who can edit this collection can change this.');
    await expect(epage.getByTestId('col-env-attach')).toHaveCount(0);
    await expect(epage.getByTestId('col-env-detach-dev')).toHaveCount(0);
    await ectx.close();
  });
});

test('[UX-M1] deleting a workspace names it and needs its name typed', async ({ page }) => {
  await registerUser(page, 'delws');
  const wsName = `Doomed WS ${Date.now()}`;
  await openNewWorkspace(page);
  await page.getByTestId('prompt-input').fill(wsName);
  await page.getByTestId('prompt-submit').click();
  await expectWorkspaceListed(page, wsName);
  await page.getByTestId('workspace-settings-btn').click();
  await page.getByTestId('delete-workspace-btn').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText(`Delete “${wsName}”?`);
  await expect(dialog).toContainText('This cannot be undone.');
  const confirm = dialog.getByTestId('confirm-btn');
  await expect(confirm).toHaveText('Delete workspace');
  await expect(confirm).toBeDisabled();
  await page.keyboard.press('Enter'); // Cancel is focused: Enter cancels
  await expect(dialog).toBeHidden();
  await page.getByTestId('delete-workspace-btn').click();
  await dialog.getByTestId('confirm-type-input').fill(wsName);
  await confirm.click();
  await expect(page.getByTestId('workspace-select')).not.toContainText(wsName);
});
