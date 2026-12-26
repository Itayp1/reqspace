import { test, expect } from '../fixtures';
import { registerUser, createCollectionUi, addViaMenu, openNodeMenu, startNewRequest, expectToast, treeNode, expandNode } from '../helpers';

// QA-02: a request created from the collection menu was not opened, so the editor kept the previous draft.
test('QA-02: a request created from the collection menu opens in the editor', async ({ page }) => {
  await registerUser(page, 'qa02');
  await createCollectionUi(page, 'Col');
  await page.getByTestId('new-tab-btn').click(); // an unrelated draft is on screen

  await startNewRequest(page, 'Col');
  await page.getByTestId('prompt-input').fill('Get Users');
  const created = page.waitForResponse((r) => r.request().method() === 'POST' && /\/collections\/[^/]+\/requests$/.test(r.url()));
  await page.getByTestId('prompt-input').press('Enter');
  const id = (await (await created).json())._id;

  // Whatever is typed now must land on the new request, not on the old draft.
  await page.getByTestId('request-url-input').fill('https://example.test/users');
  await page.getByTestId('request-save-btn').click();
  await expect.poll(async () => (await (await page.request.get(`/api/requests/${id}`)).json()).url).toBe('https://example.test/users');
});

// QA-14 / QA-60: saving a request must confirm with a toast, like Local Variables and environments do.
test('QA-14: saving a request shows a success toast', async ({ page }) => {
  await registerUser(page, 'qa14r');
  await createCollectionUi(page, 'SaveCol');
  await addViaMenu(page, 'SaveCol', 'new-request', 'SaveReq');
  await page.getByTestId('request-url-input').fill('https://example.test/saved');
  await page.getByTestId('request-save-btn').click();
  await expectToast(page, 'success', 'Request saved');
});

// QA-77: the Save dialog of a duplicated tab must default to the original request's collection, not the first one.
test('QA-77: Duplicate Tab then Save defaults to the original collection', async ({ page }) => {
  await registerUser(page, 'qa77');
  await createCollectionUi(page, 'FirstCol');
  await createCollectionUi(page, 'HomeCol');
  await addViaMenu(page, 'HomeCol', 'new-request', 'HomeReq');
  await page.getByTestId('request-url-input').fill('https://example.test/home');
  await page.getByTestId('request-save-btn').click();

  await page.locator('[data-testid^="tab-"]').filter({ hasText: 'HomeReq' }).first().click({ button: 'right' });
  await page.getByTestId('tab-menu-duplicate').click();
  await page.getByTestId('request-save-btn').click();

  const row = (n: string) => page.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: n });
  await expect(row('HomeCol')).toHaveClass(/bg-primary/);
  await expect(row('FirstCol')).not.toHaveClass(/bg-primary/);
});

// QA-64b: every Duplicate path must keep the raw {{baseUrl}} URL, never a resolved one.
test('QA-64b: tree Duplicate and Duplicate Tab keep {{baseUrl}}', async ({ page }) => {
  await registerUser(page, 'qa64b');
  await createCollectionUi(page, 'RawCol');
  await addViaMenu(page, 'RawCol', 'new-request', 'RawReq');
  const raw = '{{baseUrl}}/api/x';
  await page.getByTestId('request-url-input').fill(raw);
  await page.getByTestId('request-save-btn').click();

  await openNodeMenu(page, 'RawReq');
  await page.getByText('Duplicate', { exact: true }).click();
  await page.getByTestId('node-RawReq (Copy)').click();
  await expect(page.getByTestId('request-url-input')).toHaveValue(raw);

  await page.locator('[data-testid^="tab-"]').filter({ hasText: 'RawReq (Copy)' }).first().click({ button: 'right' });
  await page.getByTestId('tab-menu-duplicate').click();
  await expect(page.getByTestId('request-url-input')).toHaveValue(raw);
});

/**
 * The Save split-button's dropdown ("Save" / "Save As...") and the Save
 * modal's own "New collection" / "New folder" shortcuts were unreferenced by
 * any test. requests.spec.ts only ever exercises the plain Save button
 * against a collection the sidebar created first.
 */
test.describe('Save As & in-modal creation', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeEach(async ({ page }) => {
    await registerUser(page, 'saveas', 'Save User');
  });

  test('[EXPLORE-R3-SAVEPICK] an unsaved request preselects no collection; Enter does not save until one is chosen', async ({ page }) => {
    await createCollectionUi(page, 'Pick One');
    await createCollectionUi(page, 'Pick Two');
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://example.com/pick');
    await page.getByTestId('request-save-btn').click();
    const form = page.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form');
    await page.getByTestId('save-req-name-input').fill('Picked');
    await expect(form.locator('[aria-pressed="true"]')).toHaveCount(0);
    await expect(page.getByTestId('save-req-submit-btn')).toBeDisabled();
    await expect(page.getByTestId('save-req-choose-hint')).toHaveText('Choose a collection or folder.');
    await page.getByTestId('save-req-name-input').press('Enter');
    await expect(page.getByTestId('save-req-name-input')).toBeVisible();
    await form.getByRole('button', { name: 'Pick Two', exact: true }).click();
    await page.getByTestId('save-req-name-input').press('Enter');
    await expect(page.getByTestId('save-req-name-input')).toBeHidden();
    await expect(page.getByTestId('node-Picked')).toBeVisible();
  });

  test('a brand-new request can create its collection and folder from the Save modal', async ({ page }) => {
    await page.getByTestId('create-request-btn').click();
    await page.getByTestId('request-url-input').fill('https://example.com/from-modal');

    await page.getByTestId('request-save-btn').click();
    await page.getByTestId('save-req-name-input').fill('Modal Created Request');

    // With no collections yet the modal can't save — the submit button stays
    // disabled until a location exists and is selected.
    await expect(page.getByTestId('save-req-submit-btn')).toBeDisabled();

    await page.getByTestId('save-req-new-collection').click();
    await page.getByTestId('save-req-new-name').fill('Modal Collection');
    await page.getByRole('button', { name: 'Create', exact: true }).click();

    // Creating a collection selects it, which enables both submit and the
    // New folder button (that one needs a selected parent).
    await expect(page.getByTestId('save-req-submit-btn')).toBeEnabled();
    await expect(page.getByTestId('save-req-new-folder')).toBeEnabled();

    await page.getByTestId('save-req-new-folder').click();
    await page.getByTestId('save-req-new-name').fill('Modal Folder');
    await page.getByRole('button', { name: 'Create', exact: true }).click();

    await page.getByTestId('save-req-submit-btn').click();
    await expect(page.getByTestId('save-req-name-input')).toBeHidden();

    // Saving opens the collection but not the new folder, so the request is
    // only in view once the folder is expanded — which is also the proof it
    // was filed under the folder rather than at the collection root.
    await expect(page.getByTestId('node-Modal Collection')).toBeVisible();
    await expect(page.getByTestId('node-Modal Created Request')).toBeHidden();
    await page.getByTestId('node-Modal Folder').click();
    await expect(page.getByTestId('node-Modal Created Request')).toBeVisible();
    await expect(page.getByTestId('dirty-indicator')).toBeHidden();
  });

  test('Save in the dropdown saves in place; Save As... copies to a new name', async ({ page }) => {
    await page.getByTestId('new-collection-empty-btn').click();
    await page.getByTestId('prompt-input').fill('Save Target');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('node-Save Target')).toBeVisible();

    // With a collection present the empty state asks for a name and creates the saved request (QA-11).
    await page.getByTestId('create-request-btn').click();
    await page.getByTestId('prompt-input').fill('Original');
    await page.getByTestId('prompt-submit').click();
    await expect(page.getByTestId('node-Original')).toBeVisible();
    await page.getByTestId('request-url-input').fill('https://example.com/original');
    await page.getByTestId('request-save-btn').click();
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);

    // The dropdown's "Save" is the same in-place save as the main button: an
    // already-saved request must not reopen the modal.
    await page.waitForTimeout(600); // past the undo-coalescing window
    await page.getByTestId('request-url-input').fill('https://example.com/edited');
    await expect(page.getByTestId('dirty-indicator')).toBeVisible();

    await page.getByTestId('request-save-menu-btn').click();
    await page.getByTestId('save-menu-save').click();
    await expect(page.getByTestId('save-req-name-input')).toBeHidden();
    await expect(page.getByTestId('dirty-indicator')).toBeHidden();

    // "Save As..." always opens the modal, even for a saved, clean request.
    await page.getByTestId('request-save-menu-btn').click();
    await page.getByTestId('save-menu-save-as').click();
    await expect(page.getByTestId('save-req-name-input')).toBeVisible();
    await page.getByTestId('save-req-name-input').fill('Copy Of Original');
    await page.getByTestId('save-req-submit-btn').click();
    await expect(page.getByTestId('save-req-name-input')).toBeHidden();

    // Both exist afterwards — Save As creates, it doesn't rename.
    await expect(page.getByTestId('node-Original')).toBeVisible();
    await expect(page.getByTestId('node-Copy Of Original')).toBeVisible();

    // And the copy kept the edited URL.
    await page.reload();
    await expandNode(page, 'Save Target');
    await page.getByTestId('node-Copy Of Original').click();
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://example.com/edited');
  });
});

// QA-11: the empty-state "Create a Request" opened an unsaved draft while the tree asks for a name.
test('QA-11: empty-state Create a Request asks for a name and saves into the first collection', async ({ page }) => {
  await registerUser(page, 'qa11');
  await createCollectionUi(page, 'First Col');

  await page.getByTestId('create-request-btn').click();
  await page.getByTestId('prompt-input').fill('Named Request');
  await page.getByTestId('prompt-submit').click();

  await expect(page.getByTestId('node-Named Request')).toBeVisible();
  await expect(page.getByTestId('request-url-input')).toBeVisible();
});

test('QA-11: with no collection the button still opens a draft', async ({ page }) => {
  await registerUser(page, 'qa11b');
  await page.getByTestId('create-request-btn').click();
  await expect(page.getByTestId('request-url-input')).toBeVisible();
  await expect(page.getByTestId('prompt-input')).toHaveCount(0);
});

test.describe("request-dirty-state", () => {
/**
 * QA-20: renaming a request in the tree while its tab has unsaved edits turned the tab dot red
 * (the socket echo of our own rename was treated as a conflict). It must stay the orange dirty dot.
 */
test('renaming a dirty request keeps the orange dirty dot (no conflict dot)', async ({ page }) => {
  await registerUser(page, 'qa20');
  await createCollectionUi(page, 'Col20');
  await addViaMenu(page, 'Col20', 'new-request', 'Req20');
  await treeNode(page, 'Req20').click();
  await page.getByTestId('request-url-input').click();
  await page.keyboard.type('http://example.test/x');
  await expect(page.getByTestId('dirty-indicator')).toBeVisible();

  await openNodeMenu(page, 'Req20');
  await page.getByTestId('action-menu-rename').click();
  await page.getByTestId('inline-rename-input').fill('Req20 renamed');
  await page.getByTestId('inline-rename-input').press('Enter');
  await expect(page.getByTestId('node-Req20 renamed')).toBeVisible();

  // Give the socket echo time to arrive.
  await page.waitForTimeout(1500);
  await expect(page.getByTestId('conflict-indicator')).toHaveCount(0);
  await expect(page.getByTestId('dirty-indicator')).toBeVisible();
});

// SAVE-FALSE-CONFLICT: Ctrl+Z after a save restored the tab's pre-save server version along with
// the text, so the user's next save of their own request asked "A newer version exists on the server".
test('undo after a save does not make the next save conflict with that save', async ({ page }) => {
  await registerUser(page, 'undosave');
  await createCollectionUi(page, 'UndoCol');
  await addViaMenu(page, 'UndoCol', 'new-request', 'UndoReq');
  await treeNode(page, 'UndoReq').click();
  const url = page.getByTestId('request-url-input');
  const save = async () => {
    const put = page.waitForResponse(r => /\/api\/requests\/[^/]+$/.test(r.url()) && r.request().method() === 'PUT');
    await page.keyboard.press('Control+s');
    expect((await put).status()).toBe(200);
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
    return (await (await put).json())._id as string;
  };
  await url.fill('{{host}}/a');
  const id = await save();
  await page.waitForTimeout(600); // past the undo-coalescing window, so the next edit starts an undo step
  await url.click();
  await page.keyboard.type('/{{id}}');
  await save();
  await page.waitForTimeout(600);
  await page.keyboard.press('Control+z'); // back to '{{host}}/a', a state from before the last save
  await expect(url).toHaveValue('{{host}}/a');
  await url.click();
  await page.keyboard.type('/{{other}}');
  await page.keyboard.press('Control+s');
  // Saved straight away: no "newer version on the server" prompt about our own earlier save.
  await expect.poll(async () => (await (await page.request.get(`/api/requests/${id}`)).json()).url).toBe('{{host}}/a/{{other}}');
  await expect(page.getByText('Conflict detected')).toHaveCount(0);
  await expect(page.getByTestId('conflict-indicator')).toHaveCount(0);
});

// HEBREW-UNDO: with a Hebrew layout Z gives e.key 'ז' and Y gives 'ט'; request undo/redo checked e.key only.
test('HEBREW-UNDO: Ctrl+Z / Ctrl+Y undo and redo a request edit on a Hebrew keyboard layout', async ({ page }) => {
  await registerUser(page, 'hebundo');
  await createCollectionUi(page, 'HebCol');
  await addViaMenu(page, 'HebCol', 'new-request', 'HebReq');
  await treeNode(page, 'HebReq').click();
  const url = page.getByTestId('request-url-input');
  await url.fill('{{host}}/a');
  await page.waitForTimeout(600); // past the undo-coalescing window
  await url.click();
  await page.keyboard.type('/b');
  await expect(url).toHaveValue('{{host}}/a/b');
  await page.waitForTimeout(600);
  const press = (key: string, code: string) => page.evaluate(([key, code]) => {
    const ev = new KeyboardEvent('keydown', { key, code, ctrlKey: true, bubbles: true, cancelable: true });
    (document.activeElement ?? document.body).dispatchEvent(ev);
    return ev.defaultPrevented;
  }, [key, code]);
  expect(await press('ז', 'KeyZ')).toBe(true);
  await expect(url).toHaveValue('{{host}}/a');
  expect(await press('ט', 'KeyY')).toBe(true);
  await expect(url).toHaveValue('{{host}}/a/b');
});

// The unsaved-changes dot must reflect a real difference from the saved state, not "an edit happened".
test('request tab: type then delete a header value leaves the tab clean', async ({ page }) => {
  await registerUser(page, 'dirtyreq');
  await page.getByTestId('new-tab-btn').click();
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
  await page.getByRole('tab', { name: /Headers/ }).click();
  await page.getByTestId('kv-key-0').fill('X-Tmp');
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(1);
  await page.getByTestId('kv-key-0').fill('');
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
});

// the rejected-save test provokes a 400 on purpose; the app records it in fperrors
test.describe('Tree operations', () => {
  test.use({ allowFpErrors: [/Failed to update request .*status code 400/] });

  test.beforeEach(async ({ page }) => {
    await registerUser(page, 'tree');
  });

  test('a save the server rejects says so and leaves the tab dirty', async ({ page }) => {
    await createCollectionUi(page, 'Fail Col');
    await addViaMenu(page, 'Fail Col', 'new-request', 'Fragile');
    await treeNode(page, 'Fragile').click();
    await page.getByTestId('request-url-input').fill('https://will-not-save.example.test');

    await page.route('**/api/requests/*', (route) => route.request().method() === 'PUT'
      ? route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ message: 'Simulated rejection' }) })
      : route.continue());
    await page.getByTestId('request-save-btn').click();
    await expectToast(page, 'error', 'Not saved: Simulated rejection');
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(1);
    await expect(page.getByTestId('request-save-btn')).toHaveText('Save');

    // Once the server accepts it, the same tab saves cleanly.
    await page.unroute('**/api/requests/*');
    const put = page.waitForResponse(r => /\/api\/requests\//.test(r.url()) && r.request().method() === 'PUT');
    await page.getByTestId('request-save-btn').click();
    expect((await put).status()).toBe(200);
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
  });

  // SAVE-FALSE-CONFLICT-2: the save took the local text as "last saved" before the server answered, so after a
  // rejected save, typing and deleting a character showed the tab clean although the server never got the edit.
  test('after a rejected save, the tab stays dirty against what the server really has', async ({ page }) => {
    await createCollectionUi(page, 'Rej Col');
    await addViaMenu(page, 'Rej Col', 'new-request', 'Rejected');
    await treeNode(page, 'Rejected').click();
    const url = page.getByTestId('request-url-input');
    await url.fill('https://rejected.example.test');
    await page.route('**/api/requests/*', (route) => route.request().method() === 'PUT'
      ? route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ message: 'Simulated rejection' }) })
      : route.continue());
    await page.getByTestId('request-save-btn').click();
    await expectToast(page, 'error', 'Not saved: Simulated rejection');
    await page.unroute('**/api/requests/*');
    await url.click();
    await page.keyboard.press('End');
    await page.keyboard.type('x');
    await page.keyboard.press('Backspace');
    await expect(url).toHaveValue('https://rejected.example.test');
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(1);
  });

  test('re-opening a request from the tree keeps the tab\'s unsaved edits', async ({ page }) => {
    await createCollectionUi(page, 'Edit Col');
    await addViaMenu(page, 'Edit Col', 'new-request', 'First');
    await addViaMenu(page, 'Edit Col', 'new-request', 'Second');

    await treeNode(page, 'First').click();
    await page.getByTestId('request-url-input').fill('https://edited.example.test/kept');
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(1);

    await treeNode(page, 'Second').click();
    await expect(page.getByTestId('request-url-input')).toHaveValue('');
    await treeNode(page, 'First').click();
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://edited.example.test/kept');
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(1);
  });
});
});

test('[UX-G14] the Save dialog names its fields; the code dialog says variable values are in the snippet', async ({ page }) => {
  await registerUser(page, 'g14');
  await createCollectionUi(page, 'A very long collection name that the save dialog has to cut short');
  await page.getByTestId('new-tab-btn').click();
  await page.getByTestId('request-url-input').fill('https://example.test/x');
  await page.getByTestId('request-save-btn').click();
  await expect(page.getByTitle('A very long collection name that the save dialog has to cut short').last()).toBeVisible();
  await page.getByTestId('save-req-new-collection').click();
  await expect(page.getByRole('textbox', { name: 'Collection name' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.getByTestId('gen-code').click();
  await expect(page.getByTestId('snippet-note')).toHaveText('Includes the current values of your variables.');
});
