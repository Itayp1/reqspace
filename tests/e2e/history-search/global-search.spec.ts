import { test, expect, registerApi } from '../fixtures';
import { startNewRequest, registerUser, apiAs, loginAdminUi, activeWorkspaceId } from '../helpers';

/**
 * Global search (Ctrl+K) had no coverage at all. The modal is built on real
 * ARIA roles (dialog / combobox / listbox / option), so this spec drives it
 * through those rather than adding test ids.
 *
 * Note on setup: the modal searches `useLoadedTree()`, which only contains
 * folders and requests belonging to collections the sidebar has already
 * expanded (and therefore loaded). The collection is expanded on purpose
 * before searching — an un-expanded collection's children are genuinely not
 * searchable today.
 */
test.describe('Global Search', () => {
  test.describe.configure({ mode: 'serial' });

  const ts = Date.now();
  const COLLECTION = `Search Collection ${ts}`;
  const FOLDER = `Search Folder ${ts}`;
  const REQUEST = `Findable Request ${ts}`;
  const OTHER_REQUEST = `Ignored Request ${ts}`;
  const UNIQUE_URL = `https://unique-${ts}.example.com/needle`;

  test.beforeEach(async ({ page }) => {
    // Registering twice with the same address fails on the second test, so
    // fall back to logging the same user in.
    const email = `search_${ts}@example.com`;
    const creds = { email, password: 'password123' };
    const reg = await registerApi(page.request, { name: 'Search User', ...creds });
    if (!reg.ok()) await page.request.post('/api/auth/login', { data: creds });
    await page.goto('/');
    await expect(page.getByTestId('workspace-select')).toBeVisible();
  });

  test('builds a searchable tree', async ({ page }) => {
    await page.getByTestId('new-collection-empty-btn').click();
    await page.getByTestId('prompt-input').fill(COLLECTION);
    await page.getByTestId('prompt-input').press('Enter');
    const colNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId(`node-${COLLECTION}`) });
    await expect(colNode).toBeVisible();

    await colNode.hover();
    await colNode.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-new-folder').click();
    await page.getByTestId('prompt-input').fill(FOLDER);
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId(`node-${FOLDER}`)).toBeVisible();

    for (const name of [REQUEST, OTHER_REQUEST]) {
      await colNode.hover();
      await startNewRequest(page, colNode);
      await page.getByTestId('prompt-input').fill(name);
      await page.getByTestId('prompt-input').press('Enter');
      await expect(page.getByTestId(`node-${name}`)).toBeVisible();
    }

    // Give the "findable" request a URL nothing else shares, so the
    // search-by-URL assertion below can't match anything incidentally.
    await page.getByTestId(`node-${REQUEST}`).click();
    await page.getByTestId('request-url-input').fill(UNIQUE_URL);
    // The URL must be stored before the next test reloads the tree; the dirty marker clears before the save finishes.
    const saveDone = page.waitForResponse((r) => /\/api\/requests\//.test(r.url()) && r.request().method() === 'PUT' && r.ok());
    await page.getByTestId('request-save-btn').click();
    await saveDone;
    await expect(page.getByTestId('dirty-indicator')).toBeHidden();
  });

  test('Ctrl+K finds collections, folders and requests by name', async ({ page }) => {
    const colRow = page.getByTestId(`node-${COLLECTION}`);
    await expect(colRow).toBeVisible();
    await colRow.click(); // expand so the collection's children get loaded
    await expect(page.getByTestId(`node-${REQUEST}`)).toBeVisible();

    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog', { name: 'Global search' });
    await expect(dialog).toBeVisible();

    // One query that matches all three node types — they are listed
    // collections first, then folders, then requests.
    await dialog.getByRole('combobox').fill(`Search`);
    await expect(dialog.getByRole('option', { name: `collection: ${COLLECTION}` })).toBeVisible();
    await expect(dialog.getByRole('option', { name: `folder: ${FOLDER}` })).toBeVisible();

    await dialog.getByRole('combobox').fill('Findable');
    const options = dialog.getByRole('option');
    await expect(options).toHaveCount(1);
    await expect(options.first()).toHaveAttribute('aria-label', new RegExp(`^request: ${REQUEST}`));
  });

  test('matches a request by its URL, not only its name', async ({ page }) => {
    await page.getByTestId(`node-${COLLECTION}`).click();
    await expect(page.getByTestId(`node-${REQUEST}`)).toBeVisible();

    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog', { name: 'Global search' });
    await dialog.getByRole('combobox').fill(`unique-${ts}`);

    const options = dialog.getByRole('option');
    await expect(options).toHaveCount(1, { timeout: 15000 });
    await expect(options.first()).toContainText(UNIQUE_URL);
  });

  test('arrow keys move the selection and Enter opens the request', async ({ page }) => {
    await page.getByTestId(`node-${COLLECTION}`).click();
    await expect(page.getByTestId(`node-${REQUEST}`)).toBeVisible();

    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog', { name: 'Global search' });
    await dialog.getByRole('combobox').fill(`Request ${ts}`);

    // UX-E6: the first result is selected as soon as there is one.
    const options = dialog.getByRole('option');
    await expect(options).toHaveCount(2);
    await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('ArrowDown');
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');

    // ArrowUp wraps back, and past the top it wraps round to the last item.
    await page.keyboard.press('ArrowUp');
    await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowUp');
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');

    // Narrow to one result and open it with Enter.
    await dialog.getByRole('combobox').fill('Findable');
    await page.keyboard.press('Enter');

    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('request-url-input')).toHaveValue(UNIQUE_URL);
  });

  test('clicking a result opens it; a miss says so; Escape closes', async ({ page }) => {
    await page.getByTestId(`node-${COLLECTION}`).click();
    await expect(page.getByTestId(`node-${REQUEST}`)).toBeVisible();

    // The toolbar button is the other way in, alongside the shortcut.
    await page.getByLabel('Search requests').click();
    const dialog = page.getByRole('dialog', { name: 'Global search' });
    await expect(dialog).toBeVisible();

    await dialog.getByRole('combobox').fill('no-such-thing-anywhere');
    await expect(dialog.getByText('No results found for “no-such-thing-anywhere”')).toBeVisible();
    await expect(dialog.getByRole('option')).toHaveCount(0);

    await dialog.getByRole('combobox').fill('Findable');
    await dialog.getByRole('option').first().click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('request-url-input')).toHaveValue(UNIQUE_URL);

    // Reopen and dismiss with Escape — the request tab stays as it was.
    await page.keyboard.press('Control+k');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('request-url-input')).toHaveValue(UNIQUE_URL);
  });
});


// Global Search: picking a collection/folder result must reveal it in the tree and close the modal.
test('[global-search] picking a nested folder expands the tree to it', async ({ page }) => {
  await registerUser(page, 'gsreveal', 'Search Reveal');
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const list = Array.isArray(wsList) ? wsList : wsList.workspaces;
  const ws = list.find((w: any) => w.isPersonal) ?? list[0];
  const col = await (await page.request.post(`/api/workspaces/${ws.id ?? ws._id}/collections`, { data: { name: 'ColReveal' } })).json();
  const cid = col.id ?? col._id;
  const outer = await (await page.request.post(`/api/collections/${cid}/folders`, { data: { name: 'OuterReveal' } })).json();
  await page.request.post(`/api/collections/${cid}/folders`, { data: { name: 'InnerReveal', parentFolderId: outer.id ?? outer._id } });
  await page.reload();

  // Load the tree (search only sees loaded children), then collapse everything again.
  await page.getByTestId('node-ColReveal').click();
  await page.getByTestId('node-OuterReveal').click();
  await expect(page.getByTestId('node-InnerReveal')).toBeVisible();
  await page.getByTestId('node-ColReveal').click();
  await expect(page.getByTestId('node-OuterReveal')).toBeHidden();

  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Global search' });
  await dialog.getByRole('combobox').fill('InnerReveal');
  await dialog.getByRole('option', { name: 'folder: InnerReveal' }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('node-InnerReveal')).toBeVisible();

  // A collection result re-opens a collapsed collection.
  await page.getByTestId('node-ColReveal').click();
  await expect(page.getByTestId('node-OuterReveal')).toBeHidden();
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog', { name: 'Global search' }).getByRole('combobox').fill('ColReveal');
  await page.getByRole('option', { name: 'collection: ColReveal' }).click();
  await expect(page.getByTestId('node-OuterReveal')).toBeVisible();
});

test.describe('Global search path and method', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  test('[P1.2] global search shows the Collection › Folder path and finds by method', async ({ page }) => {
    const email = await registerUser(page, 'p12');
    const api = await apiAs(email);
    const wsId = (await (await api.get('/api/workspaces')).json()).find((w: any) => w.isPersonal)._id ?? undefined;
    const col = await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'PathCol' } })).json();
    const colId = col.id ?? col._id;
    const folder = await (await api.post(`/api/collections/${colId}/folders`, { data: { name: 'PathFolder' } })).json();
    await api.post(`/api/collections/${colId}/requests`, { data: { name: 'DeepReq', method: 'DELETE', url: 'http://x.test/zz', folderId: folder.id ?? folder._id } });
    await page.reload();
    await page.getByTestId('node-PathCol').click();
    await expect(page.getByTestId('node-PathFolder')).toBeVisible();
    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog', { name: 'Global search' });
    await dialog.getByRole('combobox').fill('DeepReq');
    await expect(dialog.getByTestId('search-result-path').first()).toHaveText('PathCol › PathFolder');
    await dialog.getByRole('combobox').fill('delete');
    await expect(dialog.getByRole('option', { name: /request: DeepReq/ })).toBeVisible();
  });
});

test('Ctrl+K offers "Find and replace in <collection>…" and opens the dialog', async ({ page }) => {
  await registerUser(page, 'gsfr');
  const wss = await (await page.request.get('/api/workspaces')).json();
  const wsId = (wss.find((w: any) => w.isPersonal) ?? wss[0])._id;
  await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'ReplaceCol' } });
  await page.reload();
  await expect(page.getByTestId('node-ReplaceCol')).toBeVisible();
  await page.keyboard.press('Control+k');
  const search = page.getByRole('dialog', { name: 'Global search' });
  await search.getByRole('combobox').fill('ReplaceCol');
  await search.getByRole('option', { name: 'action: Find and replace in ReplaceCol…' }).click();
  await expect(search).toBeHidden();
  await expect(page.getByTestId('find-replace-dialog')).toContainText('Find and replace in ReplaceCol');
});

test('[EXPLORE-R3-SEARCHFOCUS] Ctrl+K from a focused field puts the caret in the search box; typing goes there', async ({ page }) => {
  await registerUser(page, 'srchfocus');
  await page.getByTestId('new-tab-btn').click();
  await page.getByTestId('request-url-input').click();
  await page.keyboard.press('Control+k');
  const box = page.getByRole('dialog', { name: 'Global search' }).getByRole('combobox');
  await expect(box).toBeFocused();
  await page.keyboard.type('abc');
  await expect(box).toHaveValue('abc');
  await expect(page.getByTestId('request-url-input')).not.toHaveValue(/abc/);
});

// UX-E6: opening a result from the admin page goes back to the app.
test('[UX-E6] a search result opened from /admin shows the request', async ({ page }) => {
  await loginAdminUi(page);
  // The search covers the open workspace; the admin may have others from earlier tests.
  await expect(page.getByTestId('workspace-select')).toHaveAttribute('data-value', /.+/);
  const ws = await activeWorkspaceId(page);
  const name = `FromAdmin ${Date.now()}`;
  const made = await page.request.post(`/api/workspaces/${ws}/collections`, { data: { name }, headers: { origin: new URL(page.url()).origin } });
  expect(made.ok(), await made.text()).toBeTruthy();
  await page.goto('/admin');
  await expect(page.getByTestId('admin-tab-settings')).toBeVisible(); // the shortcut works once the page is up
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Global search' });
  await dialog.getByRole('combobox').fill(name);
  await expect(dialog.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new URL('/', page.url()).href);
  await expect(page.getByTestId(`node-${name}`)).toBeVisible();
});
