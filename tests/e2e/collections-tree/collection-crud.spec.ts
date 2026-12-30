import { test, expect, registerApi } from '../fixtures';
import { startNewRequest, selectWorkspace, activeWorkspaceId, expectWorkspaceListed, openNewWorkspace, registerUser, createCollectionUi, openNodeMenu, treeNode, apiAs, loginUi, expandNode, addViaMenu, openEmailForm, acceptInvites, expectToast } from '../helpers';
import { seedRequest } from '../requests/seed';
import { type Page } from '@playwright/test';
const uuidv4 = () => require('crypto').randomUUID();

test.describe('Collection Operations', () => {
  // Run serially to reuse state
  test.describe.configure({ mode: 'serial' });

  // Unique per run: the live server accumulates workspaces/collections across
  // every spec file in the full suite, so a fixed name would collide with
  // leftovers from earlier runs/files.
  const WORKSPACE_NAME = `Test Workspace ${Date.now()}`;
  // A serial-mode retry re-runs the whole block from the first test, which
  // creates a second, identically-named workspace — selecting by label would
  // then be ambiguous. Select by id instead, captured fresh on each attempt.
  let workspaceId = '';

  test.beforeEach(async ({ page }) => {
    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill('admin');
    await page.getByTestId('login-password').fill('admin123456');
    await page.getByTestId('login-submit').click();
    // Sign-in reloads the page right after the URL changes: wait for the app, or the next goto collides with the reload.
    await expect(page.getByTestId('workspace-select')).toBeVisible();
  });

  test('Login and create workspace', async ({ page }) => {
    // Create Workspace (custom in-app modal, not a native dialog)
    await openNewWorkspace(page);
    await page.getByTestId('prompt-input').fill(WORKSPACE_NAME);
    await page.getByTestId('prompt-submit').click();

    // Check if workspace is selected (we can assert that it appears)
    await expectWorkspaceListed(page, WORKSPACE_NAME);
    workspaceId = await activeWorkspaceId(page);
  });

  test('Create a collection', async ({ page }) => {
    await page.goto('/');
    // A fresh login defaults to whatever workspace is first for this admin —
    // with many workspaces accumulated across the suite that's not
    // necessarily the one this file created, so select it explicitly.
    await selectWorkspace(page, workspaceId);

    // Click on New collection
    const newBtn = page.getByTestId('new-collection-empty-btn');
    if (await newBtn.isVisible()) {
      await newBtn.click();
    } else {
      await page.getByTestId('new-collection-btn').click();
    }

    await page.getByTestId('prompt-input').fill('Test Collection');
    await page.getByTestId('prompt-input').press('Enter');

    // Verify it exists
    await expect(page.getByTestId('node-Test Collection')).toBeVisible();
  });

  test('right-clicking empty space in the collections tree offers New collection', async ({ page }) => {
    await page.goto('/');
    await selectWorkspace(page, workspaceId);
    const box = await page.getByTestId('collection-tree').boundingBox();
    // Bottom of the tree is empty space below the rows.
    await page.mouse.click(box!.x + 20, box!.y + box!.height - 8, { button: 'right' });
    await page.getByTestId('tree-context-new-collection').click();
    await page.getByTestId('prompt-input').fill('Right Click Collection');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('node-Right Click Collection')).toBeVisible();
  });

  test('Create a folder inside collection', async ({ page }) => {
    await page.goto('/');
    await selectWorkspace(page, workspaceId);

    // Open context menu for collection
    await page.getByTestId('node-Test Collection').hover();
    const colNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Test Collection') });
    await colNode.getByTestId('action-menu-btn').click();

    await page.getByTestId('action-menu-new-folder').click();

    await page.getByTestId('prompt-input').fill('Test Folder');
    await page.getByTestId('prompt-input').press('Enter');

    await expect(page.getByTestId('node-Test Folder')).toBeVisible();
  });

  test('Rename collection and delete folder', async ({ page }) => {
    await page.goto('/');
    await selectWorkspace(page, workspaceId);

    // Rename Collection
    await page.getByTestId('node-Test Collection').hover();
    const colNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Test Collection') });
    await colNode.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-rename').click();

    await page.getByTestId('inline-rename-input').fill('Renamed Collection');
    await page.keyboard.press('Enter');

    await expect(page.getByTestId('node-Renamed Collection')).toBeVisible();

    // A fresh page load starts every collection collapsed (open/closed state
    // isn't persisted) — expand it to reveal the folder created in the
    // previous test before trying to interact with it.
    await page.getByTestId('node-Renamed Collection').click();

    // Delete folder
    await page.getByTestId('node-Test Folder').hover();
    const folderNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Test Folder') });
    await folderNode.getByTestId('action-menu-btn').click();

    await page.getByTestId('action-menu-delete').click();
    // EXPLORE-R2-FOLDER-DEL: the dialog says what goes with the folder and where, like the collection one.
    // FOLDER-REQUEST-FOR-GOOD: a folder is deleted for good, it does not go to the recycle bin.
    await expect(page.getByRole('alertdialog')).toContainText(/Delete “Test Folder”( with \d+ requests?)?\? It is deleted for good: it does not go to the recycle bin\./);
    await page.getByTestId('confirm-btn').click();

    await expect(page.getByTestId('node-Test Folder')).not.toBeVisible();
  });

  test('duplicate, move between folders, reorder survives reload', async ({ page }) => {
    await page.goto('/');
    await selectWorkspace(page, workspaceId);

    // This workspace already has "Renamed Collection" from a previous test,
    // but the sidebar briefly renders its empty state while collections load
    // on a fresh page — wait for that load to settle so the always-present
    // header button (not the transient empty-state one) is what gets clicked.
    await expect(page.getByTestId('node-Renamed Collection')).toBeVisible();

    // 1. Create a new collection for this specific test
    await page.getByTestId('new-collection-btn').click();

    await page.getByTestId('prompt-input').fill('Sort Collection');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('node-Sort Collection')).toBeVisible();

    const colNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Sort Collection') });

    // Create Folder A
    await colNode.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-new-folder').click();
    await page.getByTestId('prompt-input').fill('Folder A');
    await page.getByTestId('prompt-input').press('Enter');

    // Create Folder B
    await colNode.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-new-folder').click();
    await page.getByTestId('prompt-input').fill('Folder B');
    await page.getByTestId('prompt-input').press('Enter');

    // Create Request Z in Folder A. Unlike collections, a folder's
    // expanded/collapsed state isn't auto-opened when a child is added to
    // it, so it has to be expanded explicitly before its requests appear.
    const folderANode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Folder A') });
    await page.getByTestId('node-Folder A').click();
    await startNewRequest(page, folderANode);
    await page.getByTestId('prompt-input').fill('Request Z');
    await page.getByTestId('prompt-input').press('Enter');

    // Create Request A in Folder A
    await startNewRequest(page, folderANode);
    await page.getByTestId('prompt-input').fill('Request A');
    await page.getByTestId('prompt-input').press('Enter');

    // Duplicate Request Z
    const reqZNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Request Z') });
    await reqZNode.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-duplicate').click();
    await expect(page.getByTestId('node-Request Z (Copy)')).toBeVisible();

    // Move Request Z (Copy) to Folder B
    const movePut = page.waitForResponse(r => r.request().method() === 'PUT' && /\/requests\//.test(r.url()));
    await page.dragAndDrop('[data-testid="node-Request Z (Copy)"]', '[data-testid="node-Folder B"]');
    await movePut;

    // Dropping on a folder expands it once the move lands, so expand it only
    // if it is still collapsed � an unconditional click would toggle it shut.
    const movedCopy = page.getByTestId('node-Request Z (Copy)');
    if (!(await movedCopy.isVisible())) await page.getByTestId('node-Folder B').click();
    await expect(movedCopy).toBeVisible();

    // Duplicate Collection (collections are prefixed "Copy of X", unlike
    // requests/folders which are suffixed "X (Copy)")
    await colNode.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-duplicate').click();
    await expect(page.getByTestId('node-Copy of Sort Collection')).toBeVisible();

    // Reload
    await page.reload();

    // Collection and Folder A stay open (remembered, R3-5)
    await expandNode(page, 'Sort Collection');
    await expandNode(page, 'Folder A');

    await expect(page.getByTestId('node-Request A')).toBeVisible();
    await expect(page.getByTestId('node-Request Z')).toBeVisible();
  });
});

test.describe('Full CRUD / Rename Matrix', () => {
  const email = `matrix_${uuidv4()}@example.com`;
  const pass = 'password123';
  const timestamp = Date.now();

  test.beforeAll(async ({ request }) => {
    // Fast register to prep user
    await registerApi(request, { name: 'Matrix Tester', email, password: pass });
  });

  test('Matrix Test: Rename Workspace, Collection, Request, Variable, and Parameter', async ({ page }) => {
    // 1. Login
    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill(email);
    await page.getByTestId('login-password').fill(pass);
    await page.getByTestId('login-submit').click();
    await expect(page).toHaveURL(/.*\/$/);

    // 2. Create Workspace and Rename it (custom in-app modal, not a native dialog)
    const wsName = `WS_${timestamp}`;
    const renamedWs = `${wsName}_Renamed`;

    await openNewWorkspace(page);
    await page.getByTestId('prompt-input').fill(wsName);
    await page.getByTestId('prompt-submit').click();
    await expectWorkspaceListed(page, wsName);
    
    // Select it
    await selectWorkspace(page, { label: wsName });

    // Rename Workspace. Opening the modal kicks off its own GET to refresh
    // name/description/isPublic, which lands in state (setName(...)) right
    // before the loading spinner clears — filling the input before that
    // finishes gets silently overwritten back to the original name.
    await page.getByTestId('workspace-settings-btn').click();
    await expect(page.getByText('Loading details...')).not.toBeVisible();
    await page.getByTestId('workspace-name-input').fill(renamedWs);
    const wsUpdateResponse = page.waitForResponse(resp =>
      /\/api\/workspaces\/[^/]+$/.test(resp.url()) && resp.request().method() === 'PUT'
    );
    await page.getByTestId('workspace-save-btn').click();
    await wsUpdateResponse;
    await page.getByTestId('close-workspace-modal').click();
    await expectWorkspaceListed(page, renamedWs);

    // 3. Create Environment, Variable, and Rename Variable
    await page.getByTestId('tab-environments').click();

    // Custom in-app modal, not a native dialog
    await page.getByTestId('new-env-btn').click();
    await page.getByTestId('prompt-input').fill('Test Env');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('env-node-Test Env')).toBeVisible();

    // Add Variable
    await page.getByTestId('add-env-var-btn').click();
    await page.getByTestId('add-var-text').click();
    await page.getByTestId('env-var-key-0').fill('old_var');
    await page.getByTestId('env-var-initial-0').fill('value1');
    await page.getByTestId('env-save-btn').click();
    // The button is also disabled while the save is in flight, so wait for the confirmation:
    // editing before it lands is overwritten when the save finishes and clears the dirty flag.
    await expect(page.getByText('Environment saved')).toBeVisible();
    await expect(page.getByTestId('env-save-btn')).toBeDisabled(); // saved: clean again
    // Rename Variable
    await page.getByTestId('env-var-key-0').fill('renamed_var');
    await page.getByTestId('env-save-btn').click();

    // 4. Create Collection, Request, and Parameter, then Rename them
    await page.getByTestId('tab-collections').click();

    // Create Collection (custom in-app modal, not a native dialog)
    const createColBtn = page.getByTestId('new-collection-empty-btn');
    if (await createColBtn.isVisible()) {
      await createColBtn.click();
    } else {
      await page.getByTestId('new-collection-btn').click();
    }
    await page.getByTestId('prompt-input').fill('Test Collection');
    await page.getByTestId('prompt-input').press('Enter');

    const colNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Test Collection') });
    await expect(colNode).toBeVisible();

    // Rename Collection
    await colNode.hover();
    await colNode.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-rename').click();
    await page.getByTestId('inline-rename-input').fill('Renamed Collection');
    await page.getByTestId('inline-rename-input').press('Enter');
    
    const renamedColNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Renamed Collection') });
    await expect(renamedColNode).toBeVisible();

    // Create Request inside Collection (custom in-app modal, not a native dialog)
    await renamedColNode.hover();
    await startNewRequest(page, renamedColNode);
    await page.getByTestId('prompt-input').fill('Initial Request');
    await page.getByTestId('prompt-input').press('Enter');

    const reqNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Initial Request') });
    await expect(reqNode).toBeVisible();

    // Rename Request
    await reqNode.hover();
    await reqNode.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-rename').click();
    await page.getByTestId('inline-rename-input').fill('Renamed Request');
    await page.getByTestId('inline-rename-input').press('Enter');

    const renamedReqNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Renamed Request') });
    await expect(renamedReqNode).toBeVisible();

    // Open the Request
    await renamedReqNode.click();
    await expect(page.getByTestId('request-url-input')).toBeVisible();

    // Add Query parameter
    await page.getByTestId('kv-key-0').fill('old_param');
    await page.getByTestId('kv-val-0').fill('old_value');
    
    // Verify it updates URL
    await expect(page.getByTestId('request-url-input')).toHaveValue(/\?old_param=old_value/);

    // Rename Query parameter
    await page.getByTestId('kv-key-0').fill('renamed_param');
    
    // Verify it updates URL with new name
    await expect(page.getByTestId('request-url-input')).toHaveValue(/\?renamed_param=old_value/);

    // Save request
    await page.getByTestId('request-save-btn').click();
    // Verify no save prompt (already in a collection)
    await expect(page.getByTestId('save-req-submit-btn')).not.toBeVisible();
    
    // Test successfully completes the full CRUD renaming matrix!
  });
});

test.describe("collection-sort-pin", () => {
test.describe('Collection menu and sort', () => {
  test('collections sort by name, creation or manual order, and the choice is kept per user across a reload', async ({ page }) => {
    await registerUser(page, 'colsort');
    for (const n of ['Bravo', 'Alpha', 'Charlie']) await createCollectionUi(page, n);
    const names = () => page.locator('[data-testid="node-Bravo"], [data-testid="node-Alpha"], [data-testid="node-Charlie"]').allTextContents();
    const sort = page.getByTestId('collection-sort-select');
    expect(await names()).toEqual(['Bravo', 'Alpha', 'Charlie']);
    await expect(sort).toHaveValue('manual');
    // UX-E5: the box says what order this is.
    await expect(sort.locator('option:checked')).toHaveText('Default order');

    const saved = page.waitForResponse(r => r.url().includes('/auth/settings') && r.request().method() === 'PUT');
    await sort.selectOption('name');
    expect((await saved).ok()).toBeTruthy();
    await expect.poll(names).toEqual(['Alpha', 'Bravo', 'Charlie']);

    // Kept on the server, not just in this browser.
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(treeNode(page, 'Alpha')).toBeVisible();
    await expect(sort).toHaveValue('name');
    await expect.poll(names).toEqual(['Alpha', 'Bravo', 'Charlie']);

    await sort.selectOption('created');
    await expect.poll(names).toEqual(['Charlie', 'Alpha', 'Bravo']);
    await sort.selectOption('manual');
    await expect.poll(names).toEqual(['Bravo', 'Alpha', 'Charlie']);
  });
});

test.describe('Favorites', () => {
  test('a favorite collection moves to the top of the tree (never duplicated), keeps its star, is kept on the server, and is removed again', async ({ page }) => {
    await registerUser(page, 'colfav');
    for (const n of ['Bravo', 'Alpha', 'Charlie']) await createCollectionUi(page, n);
    const names = () => page.getByTestId('collection-tree').locator('[data-testid="node-Bravo"], [data-testid="node-Alpha"], [data-testid="node-Charlie"]').allTextContents();
    expect(await names()).toEqual(['Bravo', 'Alpha', 'Charlie']);
    await expect(page.getByTestId('favorites-section')).toHaveCount(0);
    await openNodeMenu(page, 'Charlie');
    await expect(page.getByTestId('action-menu-pin-to-top')).toHaveCount(0);
    const saved = page.waitForResponse(r => r.url().includes('/auth/settings') && r.request().method() === 'PUT');
    await page.getByTestId('action-menu-add-to-favorites').click();
    expect((await saved).ok()).toBeTruthy();
    await expect(page.getByText('Charlie is a favorite. Favorite collections stay at the top of Collections.')).toBeVisible();
    // Only requests get a Favorites list; the collection is the same single row, now first, with its star and a divider.
    await expect(page.getByTestId('favorites-section')).toHaveCount(0);
    await expect(page.getByTestId('node-Charlie')).toHaveCount(1);
    expect(await names()).toEqual(['Charlie', 'Bravo', 'Alpha']);
    await expect(page.getByTestId('favorites-divider')).toHaveCount(1);
    await expect(page.getByTestId('favorite-mark-Charlie')).toBeVisible();
    // The star stays in place when the row is hovered (its buttons appear without pushing it aside).
    await page.mouse.move(0, 0);
    const still = (await page.getByTestId('favorite-mark-Charlie').boundingBox())!;
    await treeNode(page, 'Charlie').hover();
    await expect(treeNode(page, 'Charlie').getByTestId('add-request-btn')).toBeVisible();
    expect((await page.getByTestId('favorite-mark-Charlie').boundingBox())!.x).toBe(still.x);

    // Kept on the server, not just in this browser.
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(treeNode(page, 'Alpha')).toBeVisible();
    expect(await names()).toEqual(['Charlie', 'Bravo', 'Alpha']);

    await openNodeMenu(page, 'Charlie');
    await page.getByTestId('action-menu-remove-from-favorites').click();
    await expect(page.getByTestId('favorite-mark-Charlie')).toHaveCount(0);
    expect(await names()).toEqual(['Bravo', 'Alpha', 'Charlie']);
    // Clicking the star itself removes the favorite too.
    await openNodeMenu(page, 'Charlie');
    await page.getByTestId('action-menu-add-to-favorites').click();
    await page.getByTestId('favorite-mark-Charlie').click();
    await expect(page.getByTestId('favorite-mark-Charlie')).toHaveCount(0);
    // The first removal's toast can still be there: undo the last one.
    await page.getByRole('button', { name: 'Undo' }).last().click();
    await expect(page.getByTestId('favorite-mark-Charlie')).toBeVisible();
  });

  test('collections pinned before the upgrade are favorites at the top; a deleted one drops out', async ({ page }) => {
    await registerUser(page, 'colfavmig');
    for (const n of ['Other', 'Old pin']) await createCollectionUi(page, n);
    const wsId = await activeWorkspaceId(page);
    const tree = await (await page.request.get(`/api/workspaces/${wsId}/tree`)).json();
    const pinned = tree.collections.find((c: any) => c.name === 'Old pin');
    expect((await page.request.put('/api/auth/settings', { data: { pinnedCollections: { [wsId]: [pinned._id ?? pinned.id, 'gone-collection-id'] } } })).ok()).toBeTruthy();
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.getByTestId('collection-tree').locator('[data-testid^="node-"]').first()).toHaveText('Old pin');
    await expect(page.getByTestId('favorite-mark-Old pin')).toBeVisible();
    await expect(page.getByTestId('favorites-section')).toHaveCount(0);
    expect((await page.request.delete(`/api/collections/${pinned._id ?? pinned.id}`)).ok()).toBeTruthy();
    await page.reload();
    await expect(treeNode(page, 'Other')).toBeVisible();
    await expect(treeNode(page, 'Old pin')).toHaveCount(0);
  });

  test('a request is starred from the request header (Hebrew name), opens from the section and leaves it when deleted; also at 390px', async ({ page }) => {
    const heb = 'בקשה מועדפת עם שם ארוך בעברית';
    await seedRequest(page, 'reqfav', 'https://example.test/x');
    await page.getByTestId('node-Req').dblclick();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(heb);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId(`node-${heb}`)).toBeVisible();
    await page.getByTestId(`node-${heb}`).click();
    const star = page.getByTestId('request-favorite-btn');
    await expect(star).toHaveText('Favorite');
    await expect(star).toHaveAttribute('aria-pressed', 'false');
    await star.click();
    await expect(star).toHaveAttribute('aria-pressed', 'true');
    const row = page.getByTestId('favorites-section').getByTestId('favorite-row');
    await expect(row).toContainText(heb);
    await expect(row.getByTestId('favorite-row-collection')).toHaveText('Col');
    await expect(row).toHaveAttribute('title', `${heb}\nCol`);
    const name = row.locator('[dir="auto"]').first();
    await expect(name).toHaveCSS('text-align', 'left');
    // The collection is on its own line, so the name has the full row width.
    const nb = (await name.boundingBox())!, cb = (await row.getByTestId('favorite-row-collection').boundingBox())!;
    expect(cb.y).toBeGreaterThanOrEqual(nb.y + nb.height - 1);
    await expect(page.getByTestId(`favorite-mark-${heb}`)).toBeVisible();
    // ⋮ of the request says it is a favorite.
    await openNodeMenu(page, heb);
    await expect(page.getByTestId('action-menu-remove-from-favorites')).toBeVisible();
    await page.keyboard.press('Escape');
    // A favorite collection is not copied into the list: it is starred at the top of the tree, the list keeps only requests.
    await openNodeMenu(page, 'Col');
    await page.getByTestId('action-menu-add-to-favorites').click();
    await expect(page.getByTestId('favorites-section').getByTestId('favorite-row')).toHaveCount(1);
    await expect(page.getByTestId('favorite-mark-Col')).toBeVisible();
    await openNodeMenu(page, 'Col');
    await page.getByTestId('action-menu-remove-from-favorites').click();
    // Kept on the server; listed even while its collection is closed in the tree.
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(row).toContainText(heb);
    await expect(page.getByTestId(`node-${heb}`)).toHaveCount(0);
    // Opens the request from the section.
    await row.click();
    await expect(page.getByRole('tab', { name: new RegExp(heb) }).first()).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('request-favorite-btn')).toBeVisible();

    // Phone: the header star and the tree star are visible on touch.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('request-favorite-btn')).toBeVisible();
    const box = (await page.getByTestId('request-favorite-btn').boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload();
    await page.getByTestId('node-Col').click();

    // Deleted: gone from the section, which then hides.
    await openNodeMenu(page, heb);
    await page.getByTestId('action-menu-delete').click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByTestId(`node-${heb}`)).toHaveCount(0);
    await expect(page.getByTestId('favorites-section')).toHaveCount(0);
  });

  test('[UI-P1-12] request rows are compact: the name truncates on one line and the method label is left-aligned (R2-14)', async ({ page }) => {
    await seedRequest(page, 'treerow', 'https://example.test/x');
    const name = page.getByTestId('node-Req');
    await expect(name).toHaveCSS('text-overflow', 'ellipsis');
    await expect(name).toHaveCSS('white-space', 'nowrap');
    await expect(name.locator('xpath=preceding-sibling::span[1]')).toHaveCSS('text-align', 'left');
  });

  test('[COPY-PASTE-REQ] copy a request and paste it into another folder (menu) or collection (Ctrl/Cmd+C, V)', async ({ page }) => {
    await seedRequest(page, 'copypaste', 'https://example.test/x');
    const ws = await (await page.request.get('/api/workspaces')).json();
    const wsId = (Array.isArray(ws) ? ws : ws.workspaces).find((w: any) => w.isPersonal)?._id ?? (Array.isArray(ws) ? ws : ws.workspaces)[0]._id;
    const cols = await (await page.request.get(`/api/workspaces/${wsId}/collections`)).json();
    const colId = (Array.isArray(cols) ? cols : cols.collections)[0]._id;
    expect((await page.request.post(`/api/collections/${colId}/folders`, { data: { name: 'Dest' } })).ok()).toBeTruthy();
    expect((await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Other' } })).ok()).toBeTruthy();
    await page.reload(); // "Col" stays open (R3-5)

    // Menu: Copy on the request, Paste on the folder.
    await openNodeMenu(page, 'Req');
    await page.getByTestId('action-menu-copy').click();
    await openNodeMenu(page, 'Dest');
    await page.getByRole('menuitem', { name: 'Paste “Req”' }).click();
    await expect(page.getByText('Pasted “Req” into Col › Dest.')).toBeVisible();
    await expect(page.getByTestId('node-Req')).toHaveCount(2);

    // Keyboard: select the request, Ctrl/Cmd+C, select another collection, Ctrl/Cmd+V.
    await page.getByTestId('node-Req').first().click();
    await page.keyboard.press('ControlOrMeta+c');
    await page.getByTestId('node-Other').click();
    await page.keyboard.press('ControlOrMeta+v');
    await expect(page.getByText('Pasted “Req” into Other.')).toBeVisible();
    await expect(page.getByTestId('node-Req')).toHaveCount(3);

    // Same place again: a name clash gets "(Copy)".
    await page.keyboard.press('ControlOrMeta+v');
    await expect(page.getByTestId('node-Req (Copy)')).toBeVisible();
  });

  // COPY-PASTE-REQ round 2. "Orders API": root "Create order"; Payments (sub-folder Cards; Charge card, Get payment,
  // List orders); Refunds; Archive (`archive` requests). "Customers API": closed folder Profiles; Get customer, Update customer.
  const seedOrders = async (page: Page, prefix: string, archive = 2, extraRoot: string[] = []) => {
    await seedRequest(page, prefix, 'https://example.test/x');
    const ws = await (await page.request.get('/api/workspaces')).json();
    const list = Array.isArray(ws) ? ws : ws.workspaces;
    const wsId = (list.find((w: any) => w.isPersonal) ?? list[0])._id;
    const post = async (url: string, data: Record<string, unknown>) => {
      const r = await page.request.post(url, { data });
      expect(r.ok()).toBeTruthy();
      const j = await r.json();
      return (j._id ?? j.id) as string;
    };
    const req = (col: string, name: string, folderId?: string, method = 'GET') =>
      post(`/api/collections/${col}/requests`, { name, method, url: 'https://example.test/x', ...(folderId ? { folderId } : {}) });
    const orders = await post(`/api/workspaces/${wsId}/collections`, { name: 'Orders API' });
    const pay = await post(`/api/collections/${orders}/folders`, { name: 'Payments' });
    await post(`/api/collections/${orders}/folders`, { name: 'Cards', parentFolderId: pay });
    await post(`/api/collections/${orders}/folders`, { name: 'Refunds' });
    const arch = await post(`/api/collections/${orders}/folders`, { name: 'Archive' });
    await req(orders, 'Create order', undefined, 'POST');
    for (const n of extraRoot) await req(orders, n);
    await req(orders, 'Charge card', pay, 'POST');
    await req(orders, 'Get payment', pay);
    await req(orders, 'List orders', pay);
    for (let i = 1; i <= archive; i++) await req(orders, `Old order ${i}`, arch);
    const cust = await post(`/api/workspaces/${wsId}/collections`, { name: 'Customers API' });
    await post(`/api/collections/${cust}/folders`, { name: 'Profiles' });
    await req(cust, 'Get customer');
    await req(cust, 'Update customer', undefined, 'PUT');
    await page.reload();
    await expect(page.getByTestId('node-Orders API')).toBeVisible();
  };
  const isFocused = (loc: import('@playwright/test').Locator) => loc.evaluate((el) => el === document.activeElement);
  const toasts = (page: Page) => page.locator('[data-testid="toast-success"], [data-testid="toast-info"], [data-testid="toast-error"], [data-testid="toast-warning"]');
  /** Names sorted by their row's position on screen. */
  const yOrder = async (page: Page, names: string[]) => {
    const ys = await Promise.all(names.map(async (n) => (await treeNode(page, n).boundingBox())?.y ?? -1));
    return names.map((n, i) => [n, ys[i]] as const).sort((a, b) => a[1] - b[1]).map(([n]) => n);
  };
  /** Starts a mouse drag of `from` and holds it over `to` (top / bottom half or middle); the caller releases. */
  const dragOver = async (page: Page, from: string, to: string, where: 'top' | 'bottom' | 'middle') => {
    const a = (await treeNode(page, from).boundingBox())!;
    const b = (await treeNode(page, to).boundingBox())!;
    await page.mouse.move(a.x + 40, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + 40, a.y + a.height / 2 + 8, { steps: 3 });
    const y = where === 'top' ? b.y + b.height * 0.25 : where === 'bottom' ? b.y + b.height * 0.75 : b.y + b.height / 2;
    await page.mouse.move(b.x + 40, y, { steps: 6 });
    await page.mouse.move(b.x + 42, y); // the emulated drag sends dragover only on a move inside the row
  };
  /** Left edge of the text inside an element (not of its box). */
  const textLeft = (loc: import('@playwright/test').Locator) => loc.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().left; });
  const childrenOf = (page: Page, name: string) => treeNode(page, name).locator('xpath=following-sibling::div[1]');

  test('[COPY-PASTE-REQ-R2] R2-1 a paste into a closed long folder scrolls the new row into view, focuses it and flashes it once; no tab opens', async ({ page }) => {
    await seedOrders(page, 'cpr21', 30);
    await page.getByTestId('node-Orders API').click();
    const tabCount = await page.getByRole('tab').count();
    await openNodeMenu(page, 'Create order');
    await page.getByTestId('action-menu-copy').click();
    const created = page.waitForResponse((r) => r.request().method() === 'POST' && /\/collections\/[^/]+\/requests$/.test(r.url()));
    await openNodeMenu(page, 'Archive');
    await page.getByTestId('action-menu-paste').click();
    const body = await (await created).json();
    const row = page.locator(`[data-testid="collection-tree"] [data-node-id="${body._id ?? body.id}"]`);
    await expect(page.getByText('Pasted “Create order” into Orders API › Archive.')).toBeVisible();
    await expect(row).toHaveAttribute('data-flash', 'true');
    await expect(row).toBeInViewport();
    expect(await isFocused(row)).toBe(true);
    await page.waitForTimeout(2000);
    await expect(row).not.toHaveAttribute('data-flash', /.*/);
    expect(await page.getByRole('tab').count()).toBe(tabCount);
  });

  test('[COPY-PASTE-REQ-R2] R2-2, R2-3 the Paste label follows a rename; deleting the copied request or its folder removes Paste', async ({ page }) => {
    await seedOrders(page, 'cpr22');
    await page.getByTestId('node-Orders API').click();
    await page.getByTestId('node-Payments').click();
    await openNodeMenu(page, 'List orders');
    await page.getByTestId('action-menu-copy').click();
    await page.getByTestId('node-List orders').dblclick();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Renamed copy');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('node-Renamed copy')).toBeVisible();
    await openNodeMenu(page, 'Payments');
    await expect(page.getByTestId('action-menu-paste')).toContainText('Paste “Renamed copy”');
    await page.keyboard.press('Escape');
    await openNodeMenu(page, 'Get payment');
    await expect(page.getByTestId('action-menu-paste-here')).toContainText('Paste “Renamed copy” here');
    await page.keyboard.press('Escape');
    await openNodeMenu(page, 'Refunds');
    await page.getByTestId('action-menu-paste').click();
    await expect(childrenOf(page, 'Refunds').getByTestId('node-Renamed copy')).toBeVisible();

    // Delete the copied request (the one in Payments): Paste is gone, Ctrl/Cmd+V does nothing.
    await openNodeMenu(page, 'Renamed copy');
    await page.getByTestId('action-menu-delete').click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByTestId('node-Renamed copy')).toHaveCount(1);
    await openNodeMenu(page, 'Payments');
    await expect(page.getByRole('menuitem', { name: /^Paste/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(toasts(page)).toHaveCount(0, { timeout: 8000 });
    await treeNode(page, 'Payments').focus();
    await page.keyboard.press('ControlOrMeta+v');
    await page.waitForTimeout(500);
    await expect(toasts(page)).toHaveCount(0);
    await expect(page.getByTestId('node-Renamed copy')).toHaveCount(1);

    // Same when the folder that holds the copied request is deleted.
    await openNodeMenu(page, 'Renamed copy');
    await page.getByTestId('action-menu-copy').click();
    await openNodeMenu(page, 'Refunds');
    await page.getByTestId('action-menu-delete').click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByTestId('node-Refunds')).toHaveCount(0);
    await openNodeMenu(page, 'Payments');
    await expect(page.getByRole('menuitem', { name: /^Paste/ })).toHaveCount(0);
  });

  test('[COPY-PASTE-REQ-R2] R2-4 a focused tree row shows an inset primary ring', async ({ page }) => {
    await seedOrders(page, 'cpr24');
    await page.getByTestId('node-Orders API').click();
    await page.getByTestId('node-Refunds').click();
    const row = treeNode(page, 'Refunds');
    expect(await isFocused(row)).toBe(true);
    const shadow = () => row.evaluate((el) => getComputedStyle(el).boxShadow);
    await expect.poll(shadow).toMatch(/rgb\((255, 108, 55|194, 65, 12)\)[^,]*inset|inset[^,]*rgb\((255, 108, 55|194, 65, 12)\)/); // --color-focus, dark | light
    const tree = (await page.getByTestId('collection-tree').boundingBox())!;
    await page.mouse.click(tree.x + 10, tree.y + tree.height - 5);
    await expect.poll(shadow).not.toMatch(/rgb\((255, 108, 55|194, 65, 12)\)/);
  });

  test('[COPY-PASTE-REQ-R2] R2-5..R2-8 Paste items have stable ids and a full-label tooltip; the Pasted toast has the full path and replaces the previous one', async ({ page }) => {
    const long = ('Get "quoted" order with a very long name ' + 'x'.repeat(60)).slice(0, 60);
    await seedOrders(page, 'cpr25', 2, [long]);
    await page.getByTestId('node-Orders API').click();
    await page.getByTestId('node-Payments').click();
    await openNodeMenu(page, long);
    await page.getByTestId('action-menu-copy').click();
    await openNodeMenu(page, 'Payments');
    await expect(page.getByTestId('action-menu-paste')).toHaveAttribute('title', `Paste “${long}”`);
    await page.keyboard.press('Escape');
    await openNodeMenu(page, 'Get payment');
    await expect(page.getByTestId('action-menu-paste-here')).toHaveAttribute('title', `Paste “${long}” here`);
    await page.keyboard.press('Escape');

    await openNodeMenu(page, 'Create order');
    await page.getByTestId('action-menu-copy').click();
    await openNodeMenu(page, 'Orders API');
    await expect(page.getByTestId('action-menu-paste')).toContainText('Paste “Create order”');
    await page.keyboard.press('Escape');
    await openNodeMenu(page, 'Get payment');
    await expect(page.getByTestId('action-menu-paste-here')).toBeVisible();
    await page.keyboard.press('Escape');
    for (let i = 0; i < 3; i++) {
      await openNodeMenu(page, 'Cards');
      await page.getByTestId('action-menu-paste').click();
      if (i === 0) await expect(page.getByText('Pasted “Create order” into Orders API › Payments › Cards.')).toBeVisible();
    }
    await expect(page.getByTestId('node-Create order (Copy 2)')).toBeVisible();
    await expect(toasts(page)).toHaveCount(1);
    await expect(toasts(page)).toContainText('Pasted “Create order (Copy 2)” into Orders API › Payments › Cards.');
  });

  test('[COPY-PASTE-REQ-R2] R2-9, R2-10 dragging a request over a request shows an insertion line and drops it exactly there, also into another folder', async ({ page }) => {
    await seedOrders(page, 'cpr29');
    await page.getByTestId('node-Orders API').click();
    await page.getByTestId('node-Payments').click();
    await expect(page.getByTestId('node-List orders')).toBeVisible();

    await dragOver(page, 'List orders', 'Charge card', 'top');
    await expect(treeNode(page, 'Charge card').getByTestId('drop-line')).toHaveAttribute('data-position', 'before');
    await expect(page.getByTestId('drop-line')).toHaveCount(1);
    await page.mouse.up();
    await expect(page.getByTestId('drop-line')).toHaveCount(0);
    await expect.poll(() => yOrder(page, ['Charge card', 'Get payment', 'List orders'])).toEqual(['List orders', 'Charge card', 'Get payment']);

    await dragOver(page, 'Charge card', 'Get payment', 'bottom');
    await expect(treeNode(page, 'Get payment').getByTestId('drop-line')).toHaveAttribute('data-position', 'after');
    await page.mouse.up();
    await expect.poll(() => yOrder(page, ['Charge card', 'Get payment', 'List orders'])).toEqual(['List orders', 'Get payment', 'Charge card']);

    // Root "Create order" onto the bottom half of "Charge card" in Payments.
    const reordered = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith('/collections/reorder'));
    await dragOver(page, 'Create order', 'Charge card', 'bottom');
    await expect(treeNode(page, 'Charge card').getByTestId('drop-line')).toHaveAttribute('data-position', 'after');
    await page.mouse.up();
    await reordered;
    const order = ['List orders', 'Get payment', 'Charge card', 'Create order'];
    await expect(childrenOf(page, 'Payments').getByTestId('node-Create order')).toBeVisible();
    await expect(page.getByTestId('node-Create order')).toHaveCount(1);
    await expect.poll(() => yOrder(page, order)).toEqual(order);
    await page.reload(); // "Orders API" and "Payments" stay open (R3-5)
    await expect(childrenOf(page, 'Payments').getByTestId('node-Create order')).toBeVisible();
    await expect(page.getByTestId('node-Create order')).toHaveCount(1);
    await expect.poll(() => yOrder(page, order)).toEqual(order);

    // Over itself: no line, nothing moves.
    await dragOver(page, 'Get payment', 'Get payment', 'bottom');
    await expect(page.getByTestId('drop-line')).toHaveCount(0);
    await page.mouse.up();
    await expect.poll(() => yOrder(page, order)).toEqual(order);
  });

  test('[COPY-PASTE-REQ-R2] R2-11 a folder under the pointer is highlighted without a size change; a folder cannot go into its own sub-folder', async ({ page }) => {
    await seedOrders(page, 'cpr211');
    await page.getByTestId('node-Orders API').click();
    await page.getByTestId('node-Payments').click();
    await expect(page.getByTestId('node-List orders')).toBeVisible();
    const refunds = treeNode(page, 'Refunds');
    const h = (await refunds.boundingBox())!.height;
    await dragOver(page, 'List orders', 'Refunds', 'middle');
    await expect(refunds).toHaveAttribute('data-drop-target', 'true');
    expect(Math.abs((await refunds.boundingBox())!.height - h)).toBeLessThan(0.5);
    await expect(page.getByTestId('drop-line')).toHaveCount(0);
    await page.mouse.up();
    await expect(refunds).not.toHaveAttribute('data-drop-target', /.*/);
    await expect(childrenOf(page, 'Refunds').getByTestId('node-List orders')).toBeVisible();

    await dragOver(page, 'Payments', 'Cards', 'middle');
    await page.waitForTimeout(200);
    await expect(treeNode(page, 'Cards')).not.toHaveAttribute('data-drop-target', /.*/);
    await page.mouse.up();
    await expect(childrenOf(page, 'Payments').getByTestId('node-Cards')).toBeVisible();
  });

  test('[COPY-PASTE-REQ-R2] R2-11 a cancelled drag (Escape) leaves no drop highlight or line behind', async ({ page }) => {
    await seedOrders(page, 'cpr211esc');
    await page.getByTestId('node-Orders API').click();
    await page.getByTestId('node-Payments').click();
    await dragOver(page, 'List orders', 'Refunds', 'middle');
    await expect(treeNode(page, 'Refunds')).toHaveAttribute('data-drop-target', 'true');
    await page.keyboard.press('Escape');
    await page.mouse.move(700, 500, { steps: 5 });
    await page.mouse.up();
    await expect(page.locator('[data-drop-target]')).toHaveCount(0);
    await expect(page.getByTestId('drop-line')).toHaveCount(0);
  });

  // UX-1230-8: Ctrl+Z after a drag undid an edit of the open request instead, and a move had no way back.
  test('[UX-1230-8] Ctrl+Z in the tree leaves the open request alone; the move has its own Undo', async ({ page }) => {
    await seedOrders(page, 'ux12308');
    await page.getByTestId('node-Orders API').click();
    await page.getByTestId('node-Payments').click();
    await page.getByTestId('node-Create order').click();
    const url = page.getByTestId('request-url-input');
    await expect(url).toHaveValue('https://example.test/x');
    await page.waitForTimeout(600); // past the undo-coalescing window that opening the tab starts
    await url.fill('https://example.test/edited');
    await dragOver(page, 'Get payment', 'Refunds', 'middle');
    await page.mouse.up();
    await expect(page.getByText('Moved “Get payment” to Orders API › Refunds.')).toBeVisible();
    await page.keyboard.press('Control+z');
    await expect(url).toHaveValue('https://example.test/edited');
    await toasts(page).filter({ hasText: 'Moved “Get payment”' }).getByRole('button', { name: 'Undo' }).click();
    await expect(childrenOf(page, 'Payments').getByTestId('node-Get payment')).toBeVisible();
    await expect.poll(() => yOrder(page, ['Charge card', 'Get payment', 'List orders'])).toEqual(['Charge card', 'Get payment', 'List orders']);
    // In the editor the key still undoes the request.
    await url.click();
    await page.keyboard.press('Control+z');
    await expect(url).toHaveValue('https://example.test/x');
  });

  test('[COPY-PASTE-REQ-R2] R2-12, R2-13 a dropped folder comes back open, flashes and says where it went; Move to… says it too', async ({ page }) => {
    await seedOrders(page, 'cpr212');
    await page.getByTestId('node-Orders API').click();
    await dragOver(page, 'Archive', 'Customers API', 'middle');
    await page.mouse.up();
    await expect(page.getByText('Moved “Archive” to Customers API.')).toBeVisible();
    await expect(treeNode(page, 'Archive')).toHaveAttribute('data-flash', 'true');
    await expect(page.getByTestId('node-Get customer')).toBeVisible();
    await expect(childrenOf(page, 'Archive').getByTestId('node-Old order 1')).toBeVisible();
    await expect(childrenOf(page, 'Archive').getByTestId('node-Old order 2')).toBeVisible();

    await openNodeMenu(page, 'Get customer');
    await page.getByTestId('action-menu-move-to').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Expand Orders API' }).click();
    await dialog.getByRole('button', { name: 'Payments', exact: true }).click();
    await dialog.getByRole('button', { name: 'Move here' }).click();
    await expect(page.getByText('Moved “Get customer” to Orders API › Payments.')).toBeVisible();
    await expect(treeNode(page, 'Get customer')).toHaveAttribute('data-flash', 'true');
    await expect(childrenOf(page, 'Payments').getByTestId('node-Get customer')).toBeVisible();
  });

  test('[COPY-PASTE-REQ-R2] R2-14 siblings start at the same left edge (folder chevron = method label); one level deeper is 20px further; also at 390px', async ({ page }) => {
    await seedOrders(page, 'cpr214');
    const check = async () => {
      const chevron = (n: string) => treeNode(page, n).locator('svg').first().evaluate((el) => el.getBoundingClientRect().left);
      const method = (n: string) => textLeft(treeNode(page, n).locator('span').first());
      expect(Math.abs((await chevron('Profiles')) - (await method('Get customer')))).toBeLessThanOrEqual(1);
      expect(Math.abs((await method('Charge card')) - ((await chevron('Payments')) + 20))).toBeLessThanOrEqual(1);
    };
    await page.getByTestId('node-Customers API').click();
    await page.getByTestId('node-Orders API').click();
    await page.getByTestId('node-Payments').click();
    await expect(page.getByTestId('node-Charge card')).toBeVisible();
    await check();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: /navigation menu/ }).click();
    await expect(page.getByTestId('node-Charge card')).toBeVisible();
    await expect(check).toPass(); // the drawer slides in
  });

  test('[COPY-PASTE-REQ-R3] R3-1 a folder has Move to…: itself is not a target, it lands open, flashes and says where; viewers do not get it', async ({ page, browser }) => {
    await seedOrders(page, 'cpr31');
    await page.getByTestId('node-Orders API').click();
    await openNodeMenu(page, 'Archive');
    await page.getByTestId('action-menu-move-to').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading')).toHaveText('Move “Archive”');
    const self = dialog.getByRole('button', { name: 'Archive', exact: true });
    await expect(self).toHaveAttribute('aria-disabled', 'true');
    await expect(self).toHaveAttribute('title', "A folder can't go inside itself.");
    await dialog.getByRole('button', { name: 'Customers API', exact: true }).click();
    await dialog.getByRole('button', { name: 'Move here' }).click();
    await expect(page.getByText('Moved “Archive” to Customers API.')).toBeVisible();
    await expect(childrenOf(page, 'Customers API').getByTestId('node-Archive')).toBeVisible();
    await expect(treeNode(page, 'Archive')).toHaveAttribute('data-flash', 'true');
    await expect(childrenOf(page, 'Archive').getByTestId('node-Old order 1')).toBeVisible();
    await page.reload();
    await expect(childrenOf(page, 'Customers API').getByTestId('node-Archive')).toBeVisible();

    // A viewer of a shared workspace: no Move to… on a folder.
    const ws = await (await page.request.post('/api/workspaces', { data: { name: `R31 ${Date.now()}` } })).json();
    const wsId = ws._id ?? ws.id;
    const col = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Shared' } })).json();
    expect((await page.request.post(`/api/collections/${col._id ?? col.id}/folders`, { data: { name: 'Docs' } })).ok()).toBeTruthy();
    const ctxV = await browser.newContext();
    const pageV = await ctxV.newPage();
    const viewerEmail = await registerUser(pageV, 'cpr31v');
    expect((await page.request.post(`/api/workspaces/${wsId}/members`, { data: { email: viewerEmail, role: 'viewer' } })).ok()).toBeTruthy();
    await acceptInvites(pageV.request);
    await pageV.reload();
    await selectWorkspace(pageV, wsId);
    await pageV.getByTestId('node-Shared').click();
    await openNodeMenu(pageV, 'Docs');
    await expect(pageV.getByRole('menuitem').first()).toBeVisible();
    await expect(pageV.getByTestId('action-menu-move-to')).toHaveCount(0);
    await ctxV.close();
  });

  test('[COPY-PASTE-REQ-R3] R3-2 Move to… opens on the current place, which cannot be chosen; a name click selects and expands', async ({ page }) => {
    await seedOrders(page, 'cpr32');
    await page.getByTestId('node-Orders API').click();
    await page.getByTestId('node-Payments').click();
    await openNodeMenu(page, 'Charge card');
    await page.getByTestId('action-menu-move-to').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Collapse Orders API' })).toHaveAttribute('aria-expanded', 'true');
    await expect(dialog.getByRole('button', { name: 'Collapse Payments' })).toHaveAttribute('aria-expanded', 'true');
    const current = dialog.getByRole('button', { name: 'Payments (current)' });
    await expect(current).toHaveAttribute('aria-pressed', 'true');
    const moveHere = dialog.getByRole('button', { name: 'Move here' });
    await expect(moveHere).toBeDisabled();
    await expect(moveHere).toHaveAttribute('title', 'Already here. Pick another folder or collection.');
    await dialog.getByRole('button', { name: 'Customers API', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Customers API', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog.getByRole('button', { name: 'Profiles', exact: true })).toBeVisible();
    await expect(moveHere).toBeEnabled();
    // A second click keeps it open.
    await dialog.getByRole('button', { name: 'Customers API', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Profiles', exact: true })).toBeVisible();
    for (const chevron of await dialog.getByRole('button', { name: /^(Expand|Collapse) / }).all()) {
      const b = (await chevron.boundingBox())!;
      expect(b.width).toBeGreaterThanOrEqual(24);
      expect(b.height).toBeGreaterThanOrEqual(24);
    }
  });

  test('[COPY-PASTE-REQ-R3] R3-3 the insertion line starts at the target\'s method label (one level shows as 21px) and has a dot', async ({ page }) => {
    await seedOrders(page, 'cpr33');
    await page.getByTestId('node-Orders API').click();
    await page.getByTestId('node-Payments').click();
    await expect(page.getByTestId('node-List orders')).toBeVisible();
    const lineLeft = async (row: string) => {
      const line = treeNode(page, row).getByTestId('drop-line');
      await expect(line).toHaveCount(1);
      await expect(line.getByTestId('drop-line-dot')).toHaveCount(1);
      const l = (await line.boundingBox())!.x;
      expect(Math.abs(l - ((await textLeft(treeNode(page, row).locator(':scope > span').first())) - 4))).toBeLessThanOrEqual(1);
      return l;
    };
    // "List orders" is the last request in Payments; "Create order" is a root request.
    await dragOver(page, 'Get payment', 'List orders', 'bottom');
    const inFolder = await lineLeft('List orders');
    const b = (await treeNode(page, 'Create order').boundingBox())!;
    await page.mouse.move(b.x + 40, b.y + b.height * 0.25, { steps: 6 });
    await page.mouse.move(b.x + 42, b.y + b.height * 0.25);
    const atRoot = await lineLeft('Create order');
    expect(Math.abs(inFolder - atRoot - 21)).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    await page.mouse.move(700, 500, { steps: 5 });
    await page.mouse.up();
  });

  test('[COPY-PASTE-REQ-R3] R3-4 a reorder in the same list says above or below which request it landed', async ({ page }) => {
    await seedOrders(page, 'cpr34');
    await page.getByTestId('node-Orders API').click();
    await page.getByTestId('node-Payments').click();
    await expect(page.getByTestId('node-List orders')).toBeVisible();
    await dragOver(page, 'Get payment', 'Charge card', 'top');
    await page.mouse.up();
    await expect(toasts(page)).toContainText('Moved “Get payment” above “Charge card”.');
    await expect.poll(() => yOrder(page, ['Charge card', 'Get payment'])).toEqual(['Get payment', 'Charge card']);
    await dragOver(page, 'Get payment', 'Charge card', 'bottom');
    await page.mouse.up();
    await expect(toasts(page)).toContainText('Moved “Get payment” below “Charge card”.');
  });

  test('[COPY-PASTE-REQ-R3] R3-5 open and closed folders are remembered per user and workspace on this device', async ({ page, browser }) => {
    await seedOrders(page, 'cpr35');
    await page.getByTestId('node-Customers API').click();
    await expect(page.getByTestId('node-Profiles')).toBeVisible();
    await page.getByTestId('node-Orders API').click();
    await page.getByTestId('node-Payments').click();
    await page.getByTestId('node-Customers API').click();
    const expectSaved = async () => {
      await expect(page.getByTestId('node-Charge card')).toBeVisible();
      await expect(page.getByTestId('node-Cards')).toBeVisible();
      await expect(page.getByTestId('node-Profiles')).toHaveCount(0);
      await expect(page.getByTestId('node-Old order 1')).toHaveCount(0);
    };
    await expectSaved();
    await page.reload();
    await expectSaved();

    const home = await activeWorkspaceId(page);
    const other = await (await page.request.post('/api/workspaces', { data: { name: `R35 ${Date.now()}` } })).json();
    await page.reload();
    await selectWorkspace(page, other._id ?? other.id);
    await expect(page.getByTestId('node-Orders API')).toHaveCount(0);
    await selectWorkspace(page, home);
    await expectSaved();

    await page.getByLabel('Filter requests').fill('Old order');
    await expect(page.getByTestId('node-Old order 1')).toBeVisible();
    await page.getByLabel('Clear filter').click();
    await page.reload();
    await expectSaved();

    // Another browser (context) of the same user starts with its own, default state.
    const me = await (await page.request.get('/api/auth/me')).json();
    const ctx2 = await browser.newContext();
    const page2 = await ctx2.newPage();
    await loginUi(page2, (me.user ?? me).email);
    await expect(page2.getByTestId('node-Orders API')).toBeVisible();
    await expect(page2.getByTestId('node-Payments')).toHaveCount(0);
    await ctx2.close();
  });

  test.describe('on a touch phone', () => {
    test.use({ hasTouch: true });

    test('[COPY-PASTE-REQ-R3] R3-1, R3-2 a folder moves with Move to… on the phone; the drawer stays open; chevrons are 44px', async ({ page }) => {
      await seedOrders(page, 'cpr31t');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole('button', { name: /navigation menu/ }).click();
      await page.getByTestId('node-Orders API').click();
      await treeNode(page, 'Archive').getByTestId('action-menu-btn').click();
      await page.getByTestId('action-menu-move-to').click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('button', { name: 'Archive', exact: true })).toHaveAttribute('aria-disabled', 'true');
      // 44px where the screen is touch (pointer: coarse); the Electron target ignores hasTouch, so it gets the desktop 24px.
      const min = (await page.evaluate(() => matchMedia('(pointer: coarse)').matches)) ? 44 : 24;
      for (const chevron of await dialog.getByRole('button', { name: /^(Expand|Collapse) / }).all()) {
        const b = (await chevron.boundingBox())!;
        expect(b.width).toBeGreaterThanOrEqual(min);
        expect(b.height).toBeGreaterThanOrEqual(min);
      }
      await dialog.getByRole('button', { name: 'Customers API', exact: true }).click();
      await dialog.getByRole('button', { name: 'Move here' }).click();
      await expect(page.getByText('Moved “Archive” to Customers API.')).toBeVisible();
      await expect(childrenOf(page, 'Customers API').getByTestId('node-Archive')).toBeVisible();
      await expect(childrenOf(page, 'Archive').getByTestId('node-Old order 1')).toBeVisible();
    });
  });
});
});

test.describe("collection-workspace-actions", () => {
/**
 * Three collection context-menu actions that had no coverage: View
 * Documentation, Copy to Workspace (for both a collection and a single
 * request) and Export. collection.spec.ts covers create/rename/delete/move;
 * these are the ones that were left.
 */
test.describe('Collection Actions', () => {
  test.describe.configure({ mode: 'serial' });

  const ts = Date.now();
  const EMAIL = `colact_${ts}@example.com`;
  const SOURCE_WS = `Source WS ${ts}`;
  const TARGET_WS = `Target WS ${ts}`;
  const COLLECTION = `Docs Collection ${ts}`;

  function menuFor(page: import('@playwright/test').Page, nodeName: string) {
    return page.locator('[data-testid="node-container"]', { has: page.getByTestId(`node-${nodeName}`) });
  }

  async function openMenu(page: import('@playwright/test').Page, nodeName: string) {
    const node = menuFor(page, nodeName);
    await node.hover();
    await node.getByTestId('action-menu-btn').click();
  }

  async function login(page: import('@playwright/test').Page) {
    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill(EMAIL);
    await page.getByTestId('login-password').fill('password123');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
  }

  test('set up two workspaces and a documented collection', async ({ page }) => {
    await registerUser(page, 'colact', 'Collection User', EMAIL);

    for (const name of [TARGET_WS, SOURCE_WS]) {
      await openNewWorkspace(page);
      await page.getByTestId('prompt-input').fill(name);
      await page.getByTestId('prompt-submit').click();
      await expectWorkspaceListed(page, name);
    }
    // The last one created is the active one — build the collection there.
    await expectWorkspaceListed(page, SOURCE_WS);

    await page.getByTestId('new-collection-empty-btn').click();
    await page.getByTestId('prompt-input').fill(COLLECTION);
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId(`node-${COLLECTION}`)).toBeVisible();

    await openMenu(page, COLLECTION);
    await page.getByTestId('action-menu-new-folder').click();
    await page.getByTestId('prompt-input').fill('Nested Folder');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('node-Nested Folder')).toBeVisible();

    // One request at the collection root, with a header and a raw body so the
    // generated docs have something to render beyond the URL.
    await startNewRequest(page, COLLECTION);
    await page.getByTestId('prompt-input').fill('Root Request');
    await page.getByTestId('prompt-input').press('Enter');
    await page.getByTestId('node-Root Request').click();
    await page.getByTestId('method-select').selectOption('POST');
    await page.getByTestId('request-url-input').fill('https://api.example.com/v1/root');
    await page.getByTestId('req-tab-headers').click();
    await page.getByTestId('kv-key-0').fill('X-Documented');
    await page.getByTestId('kv-val-0').fill('header-value');
    await page.getByTestId('request-save-btn').click();
    await expect(page.getByTestId('dirty-indicator')).toBeHidden();

    // And one inside the folder, to prove the docs walk nested levels.
    await startNewRequest(page, 'Nested Folder');
    await page.getByTestId('prompt-input').fill('Nested Request');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('prompt-input')).toBeHidden();
    // Creating inside a folder auto-expands it.
    const nested = page.getByTestId('node-Nested Request');
    await expect(nested).toBeVisible();
    await nested.click();
    await page.getByTestId('request-url-input').fill('https://api.example.com/v1/nested');
    // Wait for the dirty state before saving: clicking Save earlier is a no-op, the
    // indicator is still hidden, and the URL never reaches the server.
    await expect(page.getByTestId('dirty-indicator')).toBeVisible();
    const saved = page.waitForResponse(r => r.request().method() === 'PUT' && /\/requests\//.test(r.url()));
    await page.getByTestId('request-save-btn').click();
    await saved;
    await expect(page.getByTestId('dirty-indicator')).toBeHidden();
  });

  test('View Documentation renders every request, including nested ones', async ({ page }) => {
    await login(page);
    await selectWorkspace(page, { label: SOURCE_WS });
    await expect(page.getByTestId(`node-${COLLECTION}`)).toBeVisible();

    await openMenu(page, COLLECTION);
    await page.getByTestId('action-menu-view-documentation').click();

    const modal = page.getByTestId('documentation-modal');
    await expect(modal).toBeVisible();
    await expect(modal).toContainText(`${COLLECTION} Documentation`);

    // The docs force-load the tree themselves, so nothing had to be expanded
    // in the sidebar first.
    const root = page.getByTestId('doc-request-Root Request');
    await expect(root).toContainText('POST');
    await expect(root).toContainText('https://api.example.com/v1/root');
    await expect(root).toContainText('X-Documented');
    await expect(root).toContainText('header-value');

    await expect(page.getByTestId('doc-folder-Nested Folder')).toBeVisible();
    await expect(page.getByTestId('doc-request-Nested Request')).toContainText('https://api.example.com/v1/nested');

    await page.getByTestId('documentation-close-btn').click();
    await expect(modal).toBeHidden();
  });

  test('Copy to Workspace copies a collection into another workspace', async ({ page }) => {
    await login(page);
    await selectWorkspace(page, { label: SOURCE_WS });
    await expect(page.getByTestId(`node-${COLLECTION}`)).toBeVisible();

    // duplicateCollection copies what the store has loaded, so expand the
    // collection and its folder first — otherwise the copy comes out empty.
    await page.getByTestId(`node-${COLLECTION}`).click();
    await expect(page.getByTestId('node-Root Request')).toBeVisible();
    await page.getByTestId('node-Nested Folder').click();
    await expect(page.getByTestId('node-Nested Request')).toBeVisible();

    await openMenu(page, COLLECTION);
    await page.getByTestId('action-menu-copy-to-workspace').click();
    const modal = page.getByTestId('copy-to-workspace-modal');
    await expect(modal).toBeVisible();
    // A collection copy picks a workspace only; there's no target-collection
    // select for it.
    await expect(page.getByTestId('copy-target-collection-select')).toBeHidden();

    await page.getByTestId('copy-target-workspace-select').selectOption({ label: TARGET_WS });
    await page.getByTestId('copy-submit-btn').click();
    await expect(modal).toBeHidden();

    // The original stays put...
    await expect(page.getByTestId(`node-${COLLECTION}`)).toBeVisible();

    // ...and a "Copy of" collection is in the target workspace, carrying both
    // the root request and the folder with its own request.
    await selectWorkspace(page, { label: TARGET_WS });
    const copied = page.getByTestId(`node-Copy of ${COLLECTION}`);
    await expect(copied).toBeVisible();
    await copied.click();
    await expect(page.getByTestId('node-Root Request')).toBeVisible();
    await page.getByTestId('node-Nested Folder').click();
    await expect(page.getByTestId('node-Nested Request')).toBeVisible();
  });

  test('Copy to Workspace copies a single request into a chosen collection', async ({ page }) => {
    await login(page);
    await selectWorkspace(page, { label: SOURCE_WS });
    await page.getByTestId(`node-${COLLECTION}`).click();
    await expect(page.getByTestId('node-Root Request')).toBeVisible();

    await openMenu(page, 'Root Request');
    await page.getByTestId('action-menu-copy-to-workspace').click();
    const modal = page.getByTestId('copy-to-workspace-modal');
    await expect(modal).toBeVisible();

    // A request copy needs a destination collection as well as a workspace.
    await page.getByTestId('copy-target-workspace-select').selectOption({ label: SOURCE_WS });
    await expect(page.getByTestId('copy-target-collection-select')).toBeVisible();
    await page.getByTestId('copy-target-collection-select').selectOption({ label: COLLECTION });
    await page.getByTestId('copy-submit-btn').click();
    await expect(modal).toBeHidden();

    // Copies land at the collection root under a "(Copy)" name. The
    // collection is already expanded from the start of this test, so the new
    // row should just appear — don't click the collection again, that would
    // collapse it.
    await expect(page.getByTestId('node-Root Request (Copy)')).toBeVisible();
  });

  test('Export downloads the collection as JSON with its requests', async ({ page }) => {
    await login(page);
    await selectWorkspace(page, { label: SOURCE_WS });
    await expect(page.getByTestId(`node-${COLLECTION}`)).toBeVisible();

    await openMenu(page, COLLECTION);
    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('action-menu-export').click();
    const download = await downloadPromise;

    const fs = require('fs');
    const dump = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
    const serialised = JSON.stringify(dump);
    expect(serialised).toContain(COLLECTION);
    expect(serialised).toContain('Root Request');
    expect(serialised).toContain('https://api.example.com/v1/root');
    expect(serialised).toContain('Nested Request');
  });
});

test.describe('Collection documentation and Copy to Workspace (UI)', () => {
  test.use({ allowFpErrors: [/Network Error/] });

  let seq = 0;
  const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
  const idOf = (o: any): string => o.id ?? o._id;

  async function seedTreeUser(page: Page, prefix: string) {
    const email = await registerUser(page, prefix);
    const api = await apiAs(email);
    const wsList = await (await api.get('/api/workspaces')).json();
    const ws = wsList.find((w: any) => w.isPersonal) ?? wsList[0];
    return { email, api, wsId: idOf(ws) };
  }

  const tabs = (page: Page, text: string) => page.locator('[data-testid^="tab-"]').filter({ hasText: text });
  const menuItem = (page: Page, re: RegExp) => page.locator('[data-testid^="action-menu-"]', { hasText: re }).first();

  test('[C9.5] collection documentation masks tokens and secrets until revealed', async ({ page }) => {
    const { api, wsId } = await seedTreeUser(page, 'c95');
    const col = await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C95' } })).json();
    await api.post(`/api/collections/${idOf(col)}/requests`, {
      data: { name: 'Secret req', method: 'GET', url: 'https://s.test', headers: [{ key: 'Authorization', value: 'Bearer SUPERSECRETTOKEN123', enabled: true }] },
    });
    await page.reload();
    await openNodeMenu(page, 'C95');
    await menuItem(page, /documentation/i).click();
    const modal = page.getByTestId('documentation-modal');
    await expect(modal).toBeVisible();
    await expect(modal.getByTestId('doc-request-Secret req')).toBeVisible();
    await expect(modal).not.toContainText('SUPERSECRETTOKEN123');
    await modal.getByTestId('doc-reveal-btn').first().click();
    await expect(modal).toContainText('SUPERSECRETTOKEN123');
  });

  test('[DOCS-HTML] Download HTML gives one offline file: requests, example responses, no secrets, and Try it', async ({ page }) => {
    const { api, wsId } = await seedTreeUser(page, 'docshtml');
    const col = await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'DocsHtml' } })).json();
    const req = await (await api.post(`/api/collections/${idOf(col)}/requests`, { data: {
      name: 'List items', method: 'POST', url: '{{baseUrl}}/items', description: 'Lists the items.',
      headers: [{ key: 'Authorization', value: 'Bearer HDRSECRET42', enabled: true }, { key: 'X-Tenant', value: '{{tenant}}', enabled: true }],
      body: { mode: 'raw', raw: '{"q":"</script><b>x</b>"}', rawLanguage: 'json' },
      auth: { type: 'bearer', bearer: { token: 'BEARERLIT77' } },
    } })).json();
    expect((await api.post(`/api/requests/${idOf(req)}/snapshots`, { data: {
      name: 'Happy path', request: { method: 'POST', url: '{{baseUrl}}/items' },
      response: { status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' }, body: '{"items":[{"id":1,"title":"Pen"}]}', responseTime: 5, size: 30 },
    } })).status()).toBe(201);
    const env = await (await api.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Staging', variables: [
      { key: 'baseUrl', currentValue: 'https://docs-try.test', type: 'default', enabled: true },
      { key: 'tenant', currentValue: 'ENVSECRET999', type: 'secret', enabled: true },
      { key: 'unusedVar', currentValue: 'nobody-uses-me', type: 'default', enabled: true },
    ] } })).json();
    await page.reload();
    await openNodeMenu(page, 'DocsHtml');
    await menuItem(page, /documentation/i).click();
    const modal = page.getByTestId('documentation-modal');
    await modal.getByTestId('docs-env-select').selectOption(idOf(env));
    await expect(modal.getByTestId('docs-share-link-btn')).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent('download'), modal.getByTestId('docs-download-html-btn').click()]);
    expect(download.suggestedFilename()).toBe('DocsHtml-api-docs.html');
    const html = require('fs').readFileSync(await download.path(), 'utf8');
    expect(html).not.toContain('HDRSECRET42');
    expect(html).not.toContain('ENVSECRET999');
    expect(html).not.toContain('</script><b>');
    expect(html).not.toContain('BEARERLIT77');
    expect(html, 'variables no request uses stay out').not.toContain('unusedVar');

    // Opened from disk, with no reqspace server behind it.
    await page.route('https://docs-try.test/**', route => route.fulfill({ status: 201, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: '{"created":true}' }));
    const file = test.info().outputPath('docs.html');
    await download.saveAs(file);
    await page.goto('file://' + file);
    const panel = page.getByTestId('doc-request-List items');
    await panel.locator('summary').click();
    await expect(panel).toContainText('Lists the items.');
    await expect(panel.getByTestId('doc-examples')).toContainText('Happy path');
    await expect(panel.getByTestId('doc-examples')).toContainText('items[].title');
    await expect(page.getByTestId('var-baseUrl')).toHaveValue('https://docs-try.test');
    await expect(page.getByTestId('var-tenant')).toHaveValue('');
    await page.getByTestId('var-tenant').fill('acme');
    // The removed bearer token comes back as a {{token}} the reader fills in.
    await expect(panel.getByTestId('try-headers')).toHaveValue(/Authorization: Bearer \{\{token\}\}/);
    await page.getByTestId('var-token').fill('reader-token');
    const sent = page.waitForRequest('https://docs-try.test/**');
    await panel.getByTestId('try-send').click();
    expect((await sent).headers()['authorization']).toBe('Bearer reader-token');
    await expect(panel.getByTestId('try-result')).toContainText('Live response');
    await expect(panel.getByTestId('try-result')).toContainText('201');
    await expect(panel.getByTestId('try-result')).toContainText('"created": true');

    // A server the browser cannot reach (or that refuses CORS) says so and points to cURL.
    await page.unroute('https://docs-try.test/**');
    await page.route('https://docs-try.test/**', route => route.abort('failed'));
    await panel.getByTestId('try-send').click();
    await expect(panel.getByTestId('try-blocked')).toContainText('Copy as cURL');
  });

  test('[DOCS-HTML-FOLDER] a folder\'s View Documentation shows and downloads only that folder', async ({ page }) => {
    const { api, wsId } = await seedTreeUser(page, 'docsfolder');
    const col = await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'DocsFol' } })).json();
    const folder = await (await api.post(`/api/collections/${idOf(col)}/folders`, { data: { name: 'Orders' } })).json();
    const sub = await (await api.post(`/api/collections/${idOf(col)}/folders`, { data: { name: 'Refunds', parentFolderId: idOf(folder) } })).json();
    await api.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'Create order', method: 'POST', url: 'https://o.test/orders?dryRun=true', params: [{ key: 'dryRun', value: 'true', enabled: true, description: 'Validate only, do not store' }], folderId: idOf(folder) } });
    await api.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'Refund order', method: 'POST', url: 'https://o.test/refunds', folderId: idOf(sub) } });
    await api.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'Outside', method: 'GET', url: 'https://o.test/outside' } });
    const localEnv = await (await api.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Laptop', variables: [{ key: 'baseUrl', currentValue: 'http://localhost:8080', type: 'default', enabled: true }] } })).json();
    await page.reload();
    await treeNode(page, 'DocsFol').click();
    await openNodeMenu(page, 'Orders');
    await menuItem(page, /documentation/i).click();
    const modal = page.getByTestId('documentation-modal');
    await expect(modal).toContainText('DocsFol / Orders Documentation');
    await expect(modal.getByTestId('doc-request-Refund order')).toBeVisible();
    await expect(modal.getByTestId('doc-request-Outside')).toHaveCount(0);
    // Query params are documented with their descriptions.
    await expect(modal.getByTestId('doc-request-Create order').getByTestId('doc-params')).toContainText('Validate only, do not store');
    await expect(modal.getByTestId('docs-share-link-btn')).toHaveCount(0);
    // An environment that points at localhost would not work on the reader's computer: say so.
    await expect(modal.getByTestId('docs-local-warning')).toHaveCount(0);
    await modal.getByTestId('docs-env-select').selectOption(idOf(localEnv));
    await expect(modal.getByTestId('docs-local-warning')).toContainText('localhost');
    await modal.getByTestId('docs-env-select').selectOption('');
    const [download] = await Promise.all([page.waitForEvent('download'), modal.getByTestId('docs-download-html-btn').click()]);
    expect(download.suggestedFilename()).toBe('DocsFol_Orders-api-docs.html');
    const file = test.info().outputPath('folder-docs.html');
    await download.saveAs(file);
    await page.goto('file://' + file);
    await expect(page.locator('h1')).toHaveText('DocsFol / Orders');
    await expect(page.getByTestId('doc-request-Create order')).toBeVisible();
    await expect(page.getByTestId('doc-folder-Refunds')).toBeVisible();
    await expect(page.getByTestId('doc-request-Refund order')).toBeVisible();
    await expect(page.getByTestId('doc-request-Outside')).toHaveCount(0);
  });

  test('[EXPLORE-R3-DESC] [DESCRIPTIONS] the documentation preview and the downloaded file draw collection, folder and request descriptions as Markdown, line breaks kept', async ({ page }) => {
    const { api, wsId } = await seedTreeUser(page, 'docsdesc');
    const col = await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'DocsDesc', description: 'Collection line 1\nCollection line 2' } })).json();
    const folder = await (await api.post(`/api/collections/${idOf(col)}/folders`, { data: { name: 'Orders', description: 'Folder line A\nFolder line B' } })).json();
    const getOrder = await (await api.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'Get order', method: 'GET', url: 'https://o.test/orders/1', folderId: idOf(folder), description: 'Request line 1\n**Request line 2**\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n<img src=x onerror="window.__xss=1">' } })).json();
    // EXPLORE-R3-NOTIME: an example with no time (0, e.g. imported) shows none in the file, not "0 ms".
    expect((await api.post(`/api/requests/${idOf(getOrder)}/snapshots`, { data: { name: 'Imported', request: { method: 'GET', url: 'https://o.test/orders/1' },
      response: { status: 200, statusText: 'OK', headers: {}, body: '{}', responseTime: 0, size: 2 } } })).status()).toBe(201);
    await page.reload();
    await openNodeMenu(page, 'DocsDesc');
    await menuItem(page, /documentation/i).click();
    const modal = page.getByTestId('documentation-modal');
    expect(await modal.getByTestId('doc-description').innerText()).toBe('Collection line 1\nCollection line 2');
    expect(await modal.getByTestId('doc-folder-Orders').getByTestId('doc-folder-description').innerText()).toBe('Folder line A\nFolder line B');
    const reqDesc = modal.getByTestId('doc-request-Get order').getByTestId('doc-request-description');
    await expect(reqDesc.locator('p').first()).toHaveText('Request line 1Request line 2');
    await expect(reqDesc.locator('strong')).toHaveText('Request line 2');
    await expect(reqDesc.locator('table td')).toHaveText(['1', '2']);
    await expect(reqDesc.locator('img')).toHaveCount(0);
    const [download] = await Promise.all([page.waitForEvent('download'), modal.getByTestId('docs-download-html-btn').click()]);
    const file = test.info().outputPath('desc-docs.html');
    await download.saveAs(file);
    await page.goto('file://' + file);
    expect(await page.getByTestId('doc-folder-description').innerText()).toBe('Folder line A\nFolder line B');
    const panel = page.getByTestId('doc-request-Get order');
    await panel.locator('summary').click();
    await expect(panel.getByTestId('doc-examples')).toContainText('Imported');
    await expect(panel.getByTestId('doc-examples')).not.toContainText(' ms');
    // The file draws the same Markdown: the HTML was sanitised when it was made, nothing in it runs.
    const fileDesc = panel.getByTestId('doc-request-description');
    await expect(fileDesc.locator('strong')).toHaveText('Request line 2');
    await expect(fileDesc.locator('table td')).toHaveText(['1', '2']);
    await expect(fileDesc.locator('img')).toHaveCount(0);
    await expect(fileDesc).toContainText('<img src=x onerror="window.__xss=1">');
    expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
  });

  test('[EXPLORE-R3-DOCSENV] the documentation preview shows the URLs with the chosen environment\'s values, a secret masked', async ({ page }) => {
    const { api, wsId } = await seedTreeUser(page, 'docsenv');
    const col = await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'DocsEnv' } })).json();
    await api.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'Get order', method: 'GET', url: '{{baseUrl}}/orders?key={{apiKey}}&id={{orderId}}' } });
    const env = await (await api.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Test', variables: [
      { key: 'baseUrl', currentValue: 'https://docs-env.test', type: 'default', enabled: true },
      { key: 'apiKey', currentValue: 'ENVKEY999', type: 'secret', enabled: true },
    ] } })).json();
    await page.reload();
    await openNodeMenu(page, 'DocsEnv');
    await menuItem(page, /documentation/i).click();
    const modal = page.getByTestId('documentation-modal');
    await modal.getByTestId('docs-env-select').selectOption('');
    const url = modal.getByTestId('doc-request-Get order').getByTestId('doc-request-url');
    await expect(url).toHaveText('{{baseUrl}}/orders?key={{apiKey}}&id={{orderId}}');
    await modal.getByTestId('docs-env-select').selectOption(idOf(env));
    await expect(url).toHaveText('https://docs-env.test/orders?key=••••••••&id={{orderId}}');
    await expect(modal).not.toContainText('ENVKEY999');
  });

  test('[C10.5] a failure part-way through Copy to Workspace leaves no partial collection', async ({ page }) => {
    const { api, wsId } = await seedTreeUser(page, 'c105');
    const target = await (await api.post('/api/workspaces', { data: { name: uniq('Target') } })).json();
    const col = await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C105' } })).json();
    for (const n of ['r1', 'r2', 'r3']) {
      await api.post(`/api/collections/${idOf(col)}/requests`, { data: { name: n, method: 'GET', url: `https://${n}.test` } });
    }
    await page.reload();
    let posts = 0;
    await page.route(/\/api\/collections\/[^/]+\/requests$/, async route => {
      if (route.request().method() === 'POST' && ++posts === 2) return route.abort('failed');
      return route.continue();
    });
    await openNodeMenu(page, 'C105');
    await menuItem(page, /copy to/i).click();
    await page.getByTestId('copy-target-workspace-select').selectOption(idOf(target));
    await page.getByRole('button', { name: /^copy$/i }).click();
    await page.waitForTimeout(1500);
    const cols = await (await api.get(`/api/workspaces/${idOf(target)}/collections`)).json();
    expect(cols.length, 'partial collection left in target').toBe(0);
  });

  test('[C10.6] Copy to Workspace dialog says variables/environments are not copied', async ({ page }) => {
    const { api, wsId } = await seedTreeUser(page, 'c106');
    await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C106' } });
    await page.reload();
    await openNodeMenu(page, 'C106');
    await menuItem(page, /copy to/i).click();
    await expect(page.getByTestId('copy-to-workspace-modal')).toContainText(/environments?.*not copied/i);
  });
});

test.describe('Copy to Workspace as a viewer', () => {
  test('[D10.3] a viewer with an empty personal workspace can copy a request there (default writable target, auto collection)', async ({ page, browser }) => {
    const ownerEmail = await registerUser(page, 'd103o');
    const ctxV = await browser.newContext();
    const pageV = await ctxV.newPage();
    const viewerEmail = await registerUser(pageV, 'd103v');
    const owner = await apiAs(ownerEmail);
    const ws = await (await owner.post('/api/workspaces', { data: { name: `D103 ${Date.now()}` } })).json();
    const wsId = ws.id ?? ws._id;
    const col = await (await owner.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'D103Col' } })).json();
    const r = await owner.post(`/api/collections/${col.id ?? col._id}/requests`, { data: { name: 'D103Req', method: 'GET', url: 'http://localhost/x', folderId: null } });
    expect(r.ok(), await r.text()).toBeTruthy();
    expect((await owner.post(`/api/workspaces/${wsId}/members`, { data: { email: viewerEmail, role: 'viewer' } })).ok()).toBeTruthy();
    await acceptInvites(pageV.request);

    await pageV.reload();
    await selectWorkspace(pageV, wsId);
    await pageV.getByTestId('node-D103Col').click();
    await expect(treeNode(pageV, 'D103Req')).toBeVisible();
    await openNodeMenu(pageV, 'D103Req');
    await pageV.getByTestId('action-menu-copy-to-workspace').click();
    const modal = pageV.getByTestId('copy-to-workspace-modal');
    await expect(modal).toBeVisible();
    await expect(pageV.getByTestId('copy-target-workspace-select')).not.toHaveValue(wsId);
    // [UX-L8] a workspace the copy would fail in cannot be picked, and the copy says where it went.
    await expect(modal.locator(`option[value="${wsId}"]`)).toBeDisabled();
    await expect(modal.locator(`option[value="${wsId}"]`)).toContainText('(view only)');
    await expect(modal.getByRole('button', { name: 'Close' })).toBeVisible();
    await pageV.getByTestId('copy-submit-btn').click();
    await expect(modal).toBeHidden({ timeout: 10000 });
    await expectToast(pageV, 'success', 'Copied “D103Req” to ');
    await expect(pageV.getByTestId('toast-open-workspace')).toBeVisible();

    const vctx = await apiAs(viewerEmail);
    const wss = await (await vctx.get('/api/workspaces')).json();
    const list = Array.isArray(wss) ? wss : wss.workspaces;
    const personal = list.find((w: any) => w.isPersonal);
    const cols = await (await vctx.get(`/api/workspaces/${personal.id ?? personal._id}/collections`)).json();
    expect(cols.length).toBeGreaterThan(0);

    // [EXPORT-ROLE] the same viewer can export, and is told the secrets stayed behind.
    await openNodeMenu(pageV, 'D103Col');
    await pageV.getByTestId('action-menu-export').click();
    await expect(pageV.getByText('Exported “D103Col” without secrets (view-only access)')).toBeVisible();
    await ctxV.close();
  });
});
});

// UI-BDI-DIALOG: a Hebrew name inside an English sentence reordered the quotes and the question mark.
test('UI-BDI-DIALOG: the delete dialog isolates the collection name', async ({ page }) => {
  await registerUser(page, 'bdi');
  const name = 'לקוחות 2';
  await createCollectionUi(page, name);
  await openNodeMenu(page, name);
  await page.getByTestId('action-menu-delete').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.locator('bdi')).toHaveText(name);
  await expect(dialog).toContainText(`Delete “${name}”? It moves to the recycle bin with all its folders and requests.`);
  await page.getByTestId('confirm-cancel-btn').click();

  // EXPLORE-R3-DEL-COPY: the request dialog says it is deleted for good (FOLDER-REQUEST-FOR-GOOD: not the recycle bin).
  await addViaMenu(page, name, 'new-request', 'BdiReq');
  await openNodeMenu(page, 'BdiReq');
  await page.getByTestId('action-menu-delete').click();
  await expect(page.getByRole('alertdialog')).toContainText('Delete “BdiReq”? It is deleted for good: it does not go to the recycle bin.');
});

test('a deleted collection comes back from the recycle bin, and the owner can empty it', async ({ page }) => {
  await registerUser(page, 'recycle');
  await createCollectionUi(page, 'Keep me');
  const remove = async () => {
    await openNodeMenu(page, 'Keep me');
    await page.getByTestId('action-menu-delete').click();
    await page.getByTestId('confirm-btn').click();
    await expect(page.getByTestId('node-Keep me')).toHaveCount(0);
  };
  await remove();

  await expect(page.getByTestId('recycle-bin-btn')).toBeVisible();
  await page.getByTestId('recycle-bin-btn').click();
  const bin = page.getByRole('dialog', { name: 'Recycle bin' });
  await expect(bin.getByTestId('trash-entry')).toContainText('Keep me');
  await bin.getByRole('button', { name: 'Restore Keep me' }).click();
  await expect(bin).toContainText('The recycle bin is empty');
  await bin.getByRole('button', { name: 'Close' }).last().click();
  await expect(page.getByTestId('node-Keep me')).toBeVisible();

  await remove();
  await page.getByTestId('recycle-bin-btn').click();
  await bin.getByRole('button', { name: 'Empty recycle bin' }).click();
  await page.getByRole('alertdialog').getByTestId('confirm-btn').click();
  await expect(bin).toContainText('The recycle bin is empty');
});

// EXPLORE-R2-TRASH: a request read while its collection was in the bin answered 404 for 30 s after the restore
// (the server remembered "not found"), so the open tab fell back to the list data.
test('a request inside a restored collection opens right away, also when it was asked for while deleted', async ({ page }) => {
  await seedRequest(page, 'trashreq', 'https://example.test/x');
  const ws = await (await page.request.get('/api/workspaces')).json();
  const list = Array.isArray(ws) ? ws : ws.workspaces;
  const wsId = (list.find((w: any) => w.isPersonal) ?? list[0])._id;
  const archive = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Archive' } })).json();
  const created = await page.request.post(`/api/collections/${archive._id}/requests`, { data: { name: 'List admins', method: 'GET', url: 'https://example.test/admins' } });
  expect(created.ok()).toBeTruthy();
  const reqId = (await created.json())._id;

  expect((await page.request.delete(`/api/collections/${archive._id}`)).ok()).toBeTruthy();
  expect((await page.request.get(`/api/requests/${reqId}`)).status()).toBe(404);
  const entry = (await (await page.request.get(`/api/workspaces/${wsId}/trash`)).json()).find((e: any) => e.name === 'Archive');
  expect((await page.request.post(`/api/workspaces/${wsId}/trash/${entry._id}/restore`, { data: {} })).ok()).toBeTruthy();

  const back = await page.request.get(`/api/requests/${reqId}`);
  expect(back.status()).toBe(200);
  expect((await back.json()).url).toBe('https://example.test/admins');
});


// EXPLORE-R3-EMPTY-503: with the database down, the tree load failed and the app showed an empty workspace
// ("No collections yet") while a teammate saw the database-error screen.
test.describe('database down while loading the tree', () => {
  test.use({ allowFpErrors: [/503/] });
  test('[EXPLORE-R3-EMPTY-503] a 503 on the tree shows the connection error screen, not an empty workspace', async ({ page }) => {
    await registerUser(page, 'tree503');
    await page.route('**/api/workspaces/*/tree**', (route) => route.fulfill({
      status: 503, contentType: 'application/json',
      body: JSON.stringify({ message: 'Database not available', dbError: 'Database is not connected', dbStatus: 'error' }),
    }));
    await page.reload();
    await expect(page.getByTestId('db-error')).toBeVisible();
    await expect(page.getByText('No collections yet')).toHaveCount(0);
  });
});

// UX-E2: the typed name stays when the server refuses the create.
test.describe('refused create', () => {
  test.use({ allowFpErrors: [/status code 400/] }); // the refusal below is the point of the test
  test('[UX-E2] a failed create keeps the name in the row and says why', async ({ page }) => {
    await registerUser(page, 'e2row');
    await page.route('**/api/workspaces/*/collections', (r) => (r.request().method() === 'POST'
      ? r.fulfill({ status: 400, contentType: 'application/json', body: '{"message":"Name is not allowed."}' }) : r.fallback()));
    await page.getByTestId('new-collection-empty-btn').click();
    await page.getByTestId('prompt-input').fill('Kept name');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('inline-create-error')).toHaveText('Could not create it. Name is not allowed.');
    await expect(page.getByTestId('prompt-input')).toHaveValue('Kept name');
  });
});
