import { test, expect, registerApi } from '../fixtures';
import { startNewRequest, selectWorkspace, activeWorkspaceId, expectWorkspaceListed, openNewWorkspace, registerUser, createCollectionUi, openNodeMenu, treeNode, apiAs } from '../helpers';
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
    await page.getByTestId('login-email').fill('admin');
    await page.getByTestId('login-password').fill('admin123456');
    await page.getByTestId('login-submit').click();
    await expect(page).toHaveURL(/.*\/$/);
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

    // Click on New Collection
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

    // Re-expand Collection and Folder A
    await page.getByTestId('node-Sort Collection').click();
    await page.getByTestId('node-Folder A').click();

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

    // Add Query Parameter
    await page.getByTestId('kv-key-0').fill('old_param');
    await page.getByTestId('kv-val-0').fill('old_value');
    
    // Verify it updates URL
    await expect(page.getByTestId('request-url-input')).toHaveValue(/\?old_param=old_value/);

    // Rename Query Parameter
    await page.getByTestId('kv-key-0').fill('renamed_param');
    
    // Verify it updates URL with new name
    await expect(page.getByTestId('request-url-input')).toHaveValue(/\?renamed_param=old_value/);

    // Save Request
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
  test('a favorite collection is listed in the Favorites section, starred in the tree, kept on the server, and removed again', async ({ page }) => {
    await registerUser(page, 'colfav');
    for (const n of ['Bravo', 'Alpha', 'Charlie']) await createCollectionUi(page, n);
    const names = () => page.getByTestId('collection-tree').locator('[data-testid="node-Bravo"], [data-testid="node-Alpha"], [data-testid="node-Charlie"]').allTextContents();
    expect(await names()).toEqual(['Bravo', 'Alpha', 'Charlie']);
    // Hidden while empty; no "Pin to top" any more.
    await expect(page.getByTestId('favorites-section')).toHaveCount(0);
    await openNodeMenu(page, 'Charlie');
    await expect(page.getByTestId('action-menu-pin-to-top')).toHaveCount(0);
    const saved = page.waitForResponse(r => r.url().includes('/auth/settings') && r.request().method() === 'PUT');
    await page.getByTestId('action-menu-add-to-favorites').click();
    expect((await saved).ok()).toBeTruthy();
    const section = page.getByTestId('favorites-section');
    await expect(page.getByTestId('favorites-count')).toHaveText('1');
    await expect(section.getByTestId('favorite-row')).toHaveText('Charlie');
    await expect(page.getByTestId('favorite-mark-Charlie')).toBeVisible();
    // The star stays in place when the row is hovered (its buttons appear without pushing it aside).
    await page.mouse.move(0, 0);
    const still = (await page.getByTestId('favorite-mark-Charlie').boundingBox())!;
    await treeNode(page, 'Charlie').hover();
    await expect(treeNode(page, 'Charlie').getByTestId('add-request-btn')).toBeVisible();
    expect((await page.getByTestId('favorite-mark-Charlie').boundingBox())!.x).toBe(still.x);
    // The tree keeps its own order (the section replaces pinning to the top).
    expect(await names()).toEqual(['Bravo', 'Alpha', 'Charlie']);

    // Kept on the server, not just in this browser.
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(treeNode(page, 'Alpha')).toBeVisible();
    await expect(section.getByTestId('favorite-row')).toHaveText('Charlie');
    // Collapsible.
    await page.getByTestId('favorites-toggle').click();
    await expect(page.getByTestId('favorites-list')).toHaveCount(0);
    await page.getByTestId('favorites-toggle').click();
    // A collection row reveals the collection in the tree.
    await section.getByTestId('favorite-row').click();
    await expect(treeNode(page, 'Charlie')).toBeInViewport();

    await openNodeMenu(page, 'Charlie');
    await page.getByTestId('action-menu-remove-from-favorites').click();
    await expect(page.getByTestId('favorites-section')).toHaveCount(0);
    await expect(page.getByTestId('favorite-mark-Charlie')).toHaveCount(0);
    // Clicking the star itself removes the favorite too.
    await openNodeMenu(page, 'Charlie');
    await page.getByTestId('action-menu-add-to-favorites').click();
    await page.getByTestId('favorite-mark-Charlie').click();
    await expect(page.getByTestId('favorites-section')).toHaveCount(0);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByTestId('favorite-mark-Charlie')).toBeVisible();
  });

  test('collections pinned before the upgrade are favorites; a deleted one drops out of the section', async ({ page }) => {
    await registerUser(page, 'colfavmig');
    for (const n of ['Old pin', 'Other']) await createCollectionUi(page, n);
    const wsId = await activeWorkspaceId(page);
    const tree = await (await page.request.get(`/api/workspaces/${wsId}/tree`)).json();
    const pinned = tree.collections.find((c: any) => c.name === 'Old pin');
    expect((await page.request.put('/api/auth/settings', { data: { pinnedCollections: { [wsId]: [pinned._id ?? pinned.id, 'gone-collection-id'] } } })).ok()).toBeTruthy();
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    const section = page.getByTestId('favorites-section');
    await expect(section.getByTestId('favorite-row')).toHaveText('Old pin');
    await expect(page.getByTestId('favorites-count')).toHaveText('1');
    // Many favorites: the first rows, then "Show all N" / "Show less"; the section scrolls with the tree (no box of its own).
    const more: string[] = [];
    for (let i = 0; i < 8; i++) { const c = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: `Fav ${i}` } })).json(); more.push(c._id ?? c.id); }
    expect((await page.request.put('/api/auth/settings', { data: { pinnedCollections: { [wsId]: [pinned._id ?? pinned.id, ...more] } } })).ok()).toBeTruthy();
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.getByTestId('favorites-count')).toHaveText('9');
    await expect(section.getByTestId('favorite-row')).toHaveCount(6);
    const showAll = page.getByTestId('favorites-show-all');
    await expect(showAll).toHaveText('Show all 9');
    await showAll.click();
    await expect(section.getByTestId('favorite-row')).toHaveCount(9);
    await expect(showAll).toHaveText('Show less');
    expect(await section.evaluate((el) => getComputedStyle(el).overflowY)).toBe('visible');
    expect(await page.getByTestId('collection-tree').evaluate((el, s) => el.contains(s), await section.elementHandle())).toBe(true);
    await showAll.click();
    await expect(section.getByTestId('favorite-row')).toHaveCount(6);
    // COLLECTIONS heading: count, collapses the tree.
    await expect(page.getByTestId('collections-count')).toHaveText('10');
    await page.getByTestId('collections-toggle').click();
    await expect(treeNode(page, 'Other')).toHaveCount(0);
    await page.getByTestId('collections-toggle').click();
    await expect(treeNode(page, 'Other')).toBeVisible();
    expect((await page.request.put('/api/auth/settings', { data: { pinnedCollections: { [wsId]: [pinned._id ?? pinned.id] } } })).ok()).toBeTruthy();
    expect((await page.request.delete(`/api/collections/${pinned._id ?? pinned.id}`)).ok()).toBeTruthy();
    await page.reload();
    await expect(treeNode(page, 'Other')).toBeVisible();
    await expect(page.getByTestId('favorites-section')).toHaveCount(0);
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
    // Requests come first, then collections.
    await openNodeMenu(page, 'Col');
    await page.getByTestId('action-menu-add-to-favorites').click();
    const rows = page.getByTestId('favorites-section').getByTestId('favorite-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute('data-kind', 'request');
    await expect(rows.nth(1)).toHaveAttribute('data-kind', 'collection');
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

  test('[UI-P1-12] request rows are compact: the name truncates on one line and the method label is right-aligned', async ({ page }) => {
    await seedRequest(page, 'treerow', 'https://example.test/x');
    const name = page.getByTestId('node-Req');
    await expect(name).toHaveCSS('text-overflow', 'ellipsis');
    await expect(name).toHaveCSS('white-space', 'nowrap');
    await expect(name.locator('xpath=preceding-sibling::span[1]')).toHaveCSS('text-align', 'right');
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
    await api.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'Create order', method: 'POST', url: 'https://o.test/orders', folderId: idOf(folder) } });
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

    await pageV.reload();
    await selectWorkspace(pageV, wsId);
    await pageV.getByTestId('node-D103Col').click();
    await expect(treeNode(pageV, 'D103Req')).toBeVisible();
    await openNodeMenu(pageV, 'D103Req');
    await pageV.getByTestId('action-menu-copy-to-workspace').click();
    const modal = pageV.getByTestId('copy-to-workspace-modal');
    await expect(modal).toBeVisible();
    await expect(pageV.getByTestId('copy-target-workspace-select')).not.toHaveValue(wsId);
    await pageV.getByTestId('copy-submit-btn').click();
    await expect(modal).toBeHidden({ timeout: 10000 });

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
  await expect(dialog).toContainText(`Delete "${name}"? It moves to the recycle bin with all its folders and requests.`);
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
