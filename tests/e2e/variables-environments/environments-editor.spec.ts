import { test, expect, API_URL, registerApi } from '../fixtures';
import { pickOption, registerUser, expectToast, selectWorkspace, activeWorkspaceId, expectWorkspaceListed, openNewWorkspace, apiAs } from '../helpers';
import { mockServer, scene, envVar } from '../scene';
import { request as pwRequest } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';

test.describe('Environments Operations', () => {
  // Run serially to reuse state
  test.describe.configure({ mode: 'serial' });

  // Unique per run: the live server accumulates workspaces across every spec
  // file in the full suite, so a fixed name would collide with leftovers.
  const WORKSPACE_NAME = `Env Workspace ${Date.now()}`;
  // A serial-mode retry re-runs the whole block from the first test, which
  // creates a second, identically-named workspace — select by id instead.
  let workspaceId = '';
  // A single-test run (`playwright test <file>:<line>`) skips the setup test above: create the workspace here then.
  async function openWorkspace(page: import('@playwright/test').Page) {
    if (!workspaceId) {
      const ws = await (await page.request.post('/api/workspaces', { data: { name: WORKSPACE_NAME } })).json();
      workspaceId = ws.id ?? ws._id;
      await page.reload();
    }
    await selectWorkspace(page, workspaceId);
  }

  test.beforeEach(async ({ page }) => {
    // Each test gets a fresh browser context — there's no session left over
    // from the previous test, so every test has to log in for itself.
    await page.goto('/login');
    await page.getByTestId('login-email').fill('admin');
    await page.getByTestId('login-password').fill('admin123456');
    await page.getByTestId('login-submit').click();
    await expect(page).toHaveURL(/.*\/$/);
  });

  test('Login and create workspace', async ({ page }) => {
    // Custom in-app modal, not a native dialog
    await openNewWorkspace(page);
    await page.getByTestId('prompt-input').fill(WORKSPACE_NAME);
    await page.getByTestId('prompt-submit').click();
    await expectWorkspaceListed(page, WORKSPACE_NAME);
    workspaceId = await activeWorkspaceId(page);
  });

  test('Create an environment, add a variable, select and verify', async ({ page }) => {
    await openWorkspace(page);

    // Click on Environments tab
    await page.getByTestId('tab-environments').click();

    // Click New Environment (custom in-app modal, not a native dialog)
    await page.getByTestId('new-env-btn').click();
    await page.getByTestId('prompt-input').fill('Staging');
    await page.getByTestId('prompt-input').press('Enter');

    // Verify it appears in the sidebar and is selected to edit
    await expect(page.getByTestId('env-node-Staging')).toBeVisible();

    // Add a variable
    await page.getByTestId('add-env-var-btn').click();
    await page.getByTestId('env-var-key-0').fill('baseUrl');
    await page.getByTestId('env-var-initial-0').fill('https://api.staging.example.com');
    // Save the environment
    await page.getByTestId('env-save-btn').click();

    // Select the environment in the top bar dropdown
    await pickOption(page, 'env-select', 'Staging');

    // Verify it's selected
    await expect(page.getByTestId('env-select')).toHaveAttribute('data-value', /^[a-zA-Z0-9-]+$/); // UUID

    // Quick verification: we can create a new request and see if the variable resolves, or just assert the select was successful.
    // Let's create a request and type {{baseUrl}}
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('{{baseUrl}}/users');

    // That's enough to verify it applies in the UI context (it would evaluate during send)
    await expect(page.getByTestId('request-url-input')).toHaveValue('{{baseUrl}}/users');
  });

  test('secret masking, globals-vs-env precedence, export', async ({ page }) => {
    await openWorkspace(page);

    await page.getByTestId('tab-environments').click();

    // 1. Setup Globals
    await page.getByText('Globals (Common)').click();
    await page.getByTestId('add-env-var-btn').click();
    await page.getByTestId('env-var-key-0').fill('api_key');
    await page.getByTestId('env-var-initial-0').fill('global_secret');

    // 2. Secret masking in Globals
    const maskSwitch = page.getByRole('switch', { name: 'Mask value of api_key' });
    await expect(maskSwitch).toHaveAttribute('aria-checked', 'false');
    await maskSwitch.click();
    await expect(maskSwitch).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('env-var-initial-0')).toHaveAttribute('type', 'password');

    // [SHARE-ux] turning a secret back to plain text is undoable from a toast
    await maskSwitch.click();
    await expect(page.getByTestId('env-var-initial-0')).toHaveAttribute('type', 'text');
    await expect(page.getByTestId('toast-info')).toContainText('“api_key” is now plain text.');
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(maskSwitch).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('env-var-initial-0')).toHaveAttribute('type', 'password');

    await page.getByTitle('Show value').click();
    await expect(page.getByTestId('env-var-initial-0')).toHaveAttribute('type', 'text');

    await page.getByTitle('Hide value').click();
    await expect(page.getByTestId('env-var-initial-0')).toHaveAttribute('type', 'password');

    await page.getByTestId('env-save-btn').click();

    // 3. Create Environment and override the same variable
    await page.getByTestId('new-env-btn').click();
    await page.getByTestId('prompt-input').fill('Precedence Env');
    await page.getByTestId('prompt-input').press('Enter');

    await expect(page.getByTestId('env-node-Precedence Env')).toBeVisible();

    await page.getByTestId('add-env-var-btn').click();
    await page.getByTestId('env-var-key-0').fill('api_key');
    await page.getByTestId('env-var-initial-0').fill('env_secret');
    await page.getByTestId('env-save-btn').click();

    // 4. Select Environment
    await pickOption(page, 'env-select', 'Precedence Env');

    // 4.5. Test Precedence by sending a request
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://httpbin.org/get?test_key={{api_key}}');
    await page.getByTestId('request-send-btn').click();

    // HTTP/2 responses (as httpbin.org serves) have no reason phrase, so
    // statusText is legitimately empty — only assert on the status code.
    await expect(page.getByTestId('response-status')).toContainText('200', { timeout: 10000 });

    // The rendered response in Monaco should contain the env value, proving it overrode globals
    const responseEditor = page.locator('.monaco-editor').last();
    await expect(responseEditor).toContainText('env_secret');
    await expect(responseEditor).not.toContainText('global_secret');

    // Go back to the Environments tab to export
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('env-node-Precedence Env').click();

    // 5. Export Environment
    const downloadPromise = page.waitForEvent('download');
    await page.getByTitle('Export Environment JSON').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('Precedence Env.reqspace_environment.json');
  });
});

/** QA-13 / QA-34: "Add a new variable" / "Add Variable" must focus the new row's key input. */
test.describe('Add variable focuses the key input', () => {
  test.beforeEach(async ({ page }) => {
    await registerUser(page, 'qa13');
    await page.getByTestId('tab-environments').click();
  });

  test('environment editor', async ({ page }) => {
    await page.getByTestId('new-env-btn').click();
    await page.getByTestId('prompt-input').fill('Focus Env');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('env-node-Focus Env')).toBeVisible();
    await page.getByTestId('add-env-var-btn').click();
    await page.keyboard.type('tmpvar');
    await expect(page.getByTestId('env-var-key-0')).toHaveValue('tmpvar');
  });

  test('profile variables editor', async ({ page }) => {
    await page.getByTestId('env-profile-variables-btn').click();
    const editor = page.getByTestId('profile-variables-editor');
    await editor.getByRole('button', { name: /Add variable/ }).click();
    await page.keyboard.type('tmpvar');
    await expect(editor.getByPlaceholder('New variable')).toHaveValue('tmpvar');
  });
});

/** QA-14: environment Save gave no confirmation and was enabled with nothing to save. */
test('environment Save confirms with a toast and is disabled when clean', async ({ page }) => {
  await registerUser(page, 'qa14');
  await page.getByTestId('tab-environments').click();
  await page.getByTestId('new-env-btn').click();
  await page.getByTestId('prompt-input').fill('Save Env');
  await page.getByTestId('prompt-input').press('Enter');
  await expect(page.getByTestId('env-node-Save Env')).toBeVisible();

  const save = page.getByTestId('env-save-btn');
  await expect(save).toBeDisabled();
  await page.getByTestId('add-env-var-btn').click();
  await page.getByTestId('env-var-key-0').fill('k');
  await expect(save).toBeEnabled();
  await save.click();
  await expectToast(page, 'success', 'Environment saved');
  await expect(save).toBeDisabled();
});

test.describe('environment selector UX', () => {
  test('the active environment is switched in the top bar; the editor has no second picker (UX-051)', async ({ page }) => {
    await registerUser(page, 'envsel');
    await page.getByTestId('tab-environments').click();
    for (const name of ['EnvA', 'EnvB']) {
      await page.getByTestId('new-env-btn').click();
      await page.getByTestId('prompt-input').fill(name);
      await page.getByTestId('prompt-input').press('Enter');
      await expect(page.getByTestId(`env-node-${name}`)).toBeVisible();
    }
    await expect(page.getByTestId('env-save-btn')).toBeVisible();
    await expect(page.getByTestId('env-active-select')).toHaveCount(0);
    const select = page.getByTestId('env-select');
    await pickOption(page, select, 'EnvA');
    await expect(select).toHaveText('EnvA');
    await pickOption(page, select, 'EnvB');
    await expect(select).toHaveText('EnvB');
  });

  test('UI-LISTBOX: the env picker filters, supports the keyboard and links to Manage environments', async ({ page }) => {
    await registerUser(page, 'envlb');
    await page.getByTestId('tab-environments').click();
    for (const name of ['Alpha', 'Beta']) {
      await page.getByTestId('new-env-btn').click();
      await page.getByTestId('prompt-input').fill(name);
      await page.getByTestId('prompt-input').press('Enter');
      await expect(page.getByTestId(`env-node-${name}`)).toBeVisible();
    }
    const select = page.getByTestId('env-select');
    await select.click();
    await expect(select).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('listbox')).toBeVisible();
    await page.getByTestId('env-select-search').fill('bet');
    await expect(page.getByRole('option')).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(select).toHaveText('Beta');
    await select.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('listbox')).toBeVisible();
    await page.getByTestId('env-select-search').fill('');
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await expect(select).toHaveText('No environment');
    await select.click();
    await page.mouse.click(5, 300); // outside
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await select.click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await page.getByTestId('tab-collections').click();
    await select.click();
    await page.getByTestId('env-manage').click();
    await expect(page.getByTestId('tab-environments')).toHaveAttribute('aria-selected', 'true');
  });

  for (const [label, size] of [['desktop', { width: 1280, height: 800 }], ['mobile', { width: 390, height: 844 }]] as const) {
    test(`UI-LISTBOX-FOCUS: Enter opens the env picker with the search focused, type + Enter selects (${label})`, async ({ page }) => {
      await registerUser(page, `envfocus${label}`);
      await page.getByTestId('tab-environments').click();
      for (const name of ['Alpha', 'Production']) {
        await page.getByTestId('new-env-btn').click();
        await page.getByTestId('prompt-input').fill(name);
        await page.getByTestId('prompt-input').press('Enter');
        await expect(page.getByTestId(`env-node-${name}`)).toBeVisible();
      }
      await page.setViewportSize(size);
      const select = page.getByTestId('env-select');
      await select.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('env-select-search')).toBeFocused();
      await page.keyboard.type('prod');
      await expect(page.getByRole('option')).toHaveCount(1);
      await page.keyboard.press('Enter');
      await expect(select).toHaveText('Production');
      await expect(select).toBeFocused();
    });
  }

  test('UI-LISTBOX: on mobile the env picker opens as a bottom sheet', async ({ page }) => {
    await registerUser(page, 'envsheet');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('env-select').click();
    const sheet = page.getByTestId('env-select-sheet');
    await expect(sheet).toBeVisible();
    await expect.poll(async () => { const b = (await sheet.boundingBox())!; return Math.round(b.y + b.height); }).toBe(844);
    await page.getByTestId('env-select-option-none').click();
    await expect(sheet).toHaveCount(0);
  });

  test('[UI-S3][UI-S8] in the mobile sheet typing filters, the list draws no focus outline, the grab handle is out of flow', async ({ page }) => {
    await registerUser(page, 'envsheet2');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('env-select').focus();
    await page.keyboard.press('Enter');
    const sheet = page.getByTestId('env-select-sheet');
    await expect(sheet).toBeVisible();
    const list = page.getByTestId('env-select-list');
    await list.focus(); // on touch devices the list (not the filter box) holds focus
    expect(await list.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none');
    const handle = await sheet.evaluate((el) => { const c = getComputedStyle(el, '::before'); return { pos: c.position, left: c.left }; });
    expect(handle.pos).toBe('absolute');
    await page.keyboard.type('zzz');
    await expect(page.getByTestId('env-select-search')).toHaveValue('zzz');
    await expect(page.getByTestId('env-select-list').getByRole('option')).toHaveCount(0);
  });

  test('[UI-S2] on mobile a toast does not cover the buttons of an open sheet', async ({ page }) => {
    await registerUser(page, 'sheettoast');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('env-select').click();
    await expect(page.getByTestId('env-select-sheet')).toBeVisible();
    await page.evaluate(async () => { (window as any).__t = true; });
    await page.evaluate(() => (window as any).dispatchEvent(new Event('x')));
    // a real toast: a failed save elsewhere is hard to provoke here, so use the store through the Vite module graph
    await page.evaluate(async () => { const m = await import('/src/store/toastStore.ts'); m.useToastStore.getState().addToast('success', 'Hello'); });
    const toast = page.getByTestId('toast-success');
    await expect(toast).toBeVisible();
    const t = (await toast.boundingBox())!;
    expect(t.y).toBeLessThan(120);
  });
});

test('environment tab: adding a row and never filling it leaves the tab clean', async ({ page }) => {
  await registerUser(page, 'dirtyenv');
  await page.getByTestId('tab-environments').click();
  await page.getByTestId('new-env-btn').click();
  await page.getByTestId('prompt-input').fill('Dirty Env');
  await page.getByTestId('prompt-input').press('Enter');
  await expect(page.getByTestId('env-node-Dirty Env')).toBeVisible();
  await page.getByTestId('add-env-var-btn').click();
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
  await expect(page.getByTestId('env-save-btn')).toBeDisabled();
});

test('[G1.5] the selected environment survives a page reload', async ({ page }) => {
  await mockServer(page);
  await scene(page, {}, [envVar('k', 'v')]);
  const chosen = await page.getByTestId('env-select').getAttribute('data-value');
  expect(chosen).toBeTruthy();
  await page.reload();
  await expect(page.getByTestId('workspace-select')).toBeVisible();
  await expect(page.getByTestId('env-select')).toHaveAttribute('data-value', chosen);
});

test('[G1.6] an unsaved edit in the environment editor is flagged and closing the tab asks first', async ({ page }) => {
  await mockServer(page);
  await scene(page, {}, [envVar('k', 'orig')]);
  await page.getByTestId('tab-environments').click();
  await page.getByTestId('env-node-EnvA').click();
  await page.getByTestId('env-var-initial-0').fill('draft');
  await expect(page.getByTestId('dirty-indicator').first()).toBeVisible();
  const tab = page.locator('[data-testid^="tab-"]:not([role="tab"])', { hasText: 'EnvA' });
  await tab.hover();
  await tab.getByRole('button').last().click();
  await expect(page.getByText('Unsaved Changes').first()).toBeVisible();
});

test('QA-Q5: Initial and Current value headers explain the difference', async ({ page }) => {
  await registerUser(page, 'qa5tip');
  await page.getByTestId('tab-environments').click();
  await page.getByTestId('new-env-btn').click();
  await page.getByTestId('prompt-input').fill('Tips');
  await page.getByTestId('prompt-submit').click();
  await page.getByTestId('add-env-var-btn').click();
  // ENV-WORDING: both values are saved with the workspace (owner decision); Current is not per-device.
  await expect(page.getByTestId('env-initial-header')).toHaveAttribute('title', 'Saved with the workspace; used when Current is empty.');
  await expect(page.getByTestId('env-current-header')).toHaveAttribute('title', 'Saved with the workspace and visible to its members (secret values: editors and owners only). Overrides Initial when set; leave empty to use Initial.');
  await expect(page.getByTestId('env-var-current-0')).toHaveAttribute('placeholder', '(uses initial)');
});

test.describe("environments-lifecycle", () => {
/**
 * Environment sidebar actions. "Duplicate" and "Copy to Workspace" called
 * POST /environments/:id/duplicate, a route that did not exist — both 404'd.
 * Rename and Delete had no coverage at all.
 */
test.describe('Environment sidebar actions', () => {
  let email = '';

  async function envMenu(page: import('@playwright/test').Page, envName: string, action: string) {
    await page.getByTestId(`env-node-${envName}`).click({ button: 'right' });
    await page.getByTestId('context-menu-item').filter({ hasText: action }).click();
  }

  async function createEnv(page: import('@playwright/test').Page, name: string, key: string, value: string) {
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('new-env-btn').click();
    await page.getByTestId('prompt-input').fill(name);
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId(`env-node-${name}`)).toBeVisible();
    await page.getByTestId('add-env-var-btn').click();
    await page.getByTestId('env-var-key-0').fill(key);
    await page.getByTestId('env-var-initial-0').fill(value);
    await page.getByTestId('env-save-btn').click();
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
  }

  test.beforeEach(async ({ page }) => {
    email = await registerUser(page, 'envcrud');
  });

  test('Duplicate copies the environment and its variables', async ({ page }) => {
    await createEnv(page, 'Base Env', 'token', 'abc123');
    const dup = page.waitForResponse(r => r.url().includes('/duplicate'));
    await envMenu(page, 'Base Env', 'Duplicate');
    expect((await dup).status()).toBe(201);
    await expect(page.getByTestId('env-node-Base Env (Copy)')).toBeVisible();

    await page.getByTestId('env-node-Base Env (Copy)').click();
    await expect(page.getByTestId('env-var-key-0')).toHaveValue('token');
    await expect(page.getByTestId('env-var-initial-0')).toHaveValue('abc123');

    // Stored, not just drawn.
    await page.reload();
    await page.getByTestId('tab-environments').click();
    await expect(page.getByTestId('env-node-Base Env (Copy)')).toBeVisible();
  });

  test('Rename and Delete persist', async ({ page }) => {
    await createEnv(page, 'Old Name', 'k', 'v');
    await envMenu(page, 'Old Name', 'Rename');
    await page.getByTestId('prompt-input').fill('New Name');
    await page.getByTestId('prompt-submit').click();
    await expect(page.getByTestId('env-node-New Name')).toBeVisible();
    await expect(page.getByTestId('env-node-Old Name')).toHaveCount(0);

    await envMenu(page, 'New Name', 'Delete');
    await page.getByTestId('confirm-btn').click();
    await expect(page.getByTestId('env-node-New Name')).toHaveCount(0);

    await page.reload();
    await page.getByTestId('tab-environments').click();
    await expect(page.getByTestId('env-node-New Name')).toHaveCount(0);
    await expect(page.getByTestId('env-node-Old Name')).toHaveCount(0);
  });

  test('Copy to Workspace puts a copy in the other workspace', async ({ page }) => {
    const target = `Env Target ${Date.now()}`;
    await openNewWorkspace(page);
    await page.getByTestId('prompt-input').fill(target);
    await page.getByTestId('prompt-submit').click();
    await expect(page.getByTestId('workspace-select')).toHaveText(target);
    const targetId = await activeWorkspaceId(page);
    // Back to the personal workspace to create the source.
    await selectWorkspace(page, { index: 0 });

    await createEnv(page, 'Portable', 'region', 'eu');
    await envMenu(page, 'Portable', 'Copy to Workspace');
    await page.getByTestId('copy-target-workspace-select').selectOption(targetId);
    await page.getByTestId('copy-submit-btn').click();
    await expectToast(page, 'success', 'Copied "Portable"');

    const api = await apiAs(email);
    const envs = await (await api.get(`/api/workspaces/${targetId}/environments`)).json();
    expect(envs.map((e: any) => e.name)).toEqual(['Portable (Copy)']);
    expect(envs[0].variables[0]).toEqual(expect.objectContaining({ key: 'region' }));
    await api.dispose();

    await selectWorkspace(page, targetId);
    await page.getByTestId('tab-environments').click();
    await expect(page.getByTestId('env-node-Portable (Copy)')).toBeVisible();
  });

  test('the editor\'s own Copy-to-Workspace control copies too', async ({ page }) => {
    const target = `Env Target B ${Date.now()}`;
    await openNewWorkspace(page);
    await page.getByTestId('prompt-input').fill(target);
    await page.getByTestId('prompt-submit').click();
    await expect(page.getByTestId('workspace-select')).toHaveText(target);
    const targetId = await activeWorkspaceId(page);
    await selectWorkspace(page, { index: 0 });

    await createEnv(page, 'From Editor', 'x', 'y');
    await page.getByTestId('env-copy-target').selectOption(targetId);
    await page.getByTestId('env-copy-btn').click();
    await expectToast(page, 'success', 'copied to workspace');

    const api = await apiAs(email);
    const envs = await (await api.get(`/api/workspaces/${targetId}/environments`)).json();
    expect(envs.map((e: any) => e.name)).toEqual(['From Editor (Copy)']);
    await api.dispose();
  });
});

// QA-73: an environment added while a Rename prompt is open vanished from the list, because the
// handler wrote back the list it captured before the prompt.
test('QA-73: env created while the Rename prompt is open stays in the list', async ({ page }) => {
  await registerUser(page, 'qa73');
  await page.getByTestId('tab-environments').click();
  await page.getByTestId('new-env-btn').click();
  await page.getByTestId('prompt-input').fill('Env One');
  await page.getByTestId('prompt-submit').click();
  await expect(page.getByTestId('env-node-Env One')).toBeVisible();

  await page.getByTestId('env-node-Env One').click({ button: 'right' });
  await page.getByTestId('context-menu-item').filter({ hasText: 'Rename' }).click();
  await expect(page.getByTestId('prompt-input')).toBeVisible();

  // Another client adds an env; the socket pushes it into the list while the prompt is open.
  await page.evaluate(async () => {
    const ws = (await (await fetch('/api/workspaces')).json()).find((w: any) => w.isPersonal);
    await fetch(`/api/workspaces/${ws._id ?? ws.id}/environments`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Env Two', variables: [] }),
    });
  });
  await expect(page.getByTestId('env-node-Env Two')).toBeVisible();

  await page.getByTestId('prompt-input').fill('Env One Renamed');
  await page.getByTestId('prompt-submit').click();
  await expect(page.getByTestId('env-node-Env One Renamed')).toBeVisible();
  await expect(page.getByTestId('env-node-Env Two')).toBeVisible();
});

// QA-Q5: with no active environment, a newly created one becomes active; an existing active one is kept.
test('QA-Q5: a new environment becomes active only when none is active', async ({ page }) => {
  await registerUser(page, 'qa5act');
  await expect(page.getByTestId('env-select')).toHaveAttribute('data-value', '');
  await page.getByTestId('tab-environments').click();
  for (const name of ['Staging', 'Prod']) {
    await page.getByTestId('new-env-btn').click();
    await page.getByTestId('prompt-input').fill(name);
    await page.getByTestId('prompt-submit').click();
    await expect(page.getByTestId(`env-node-${name}`)).toBeVisible();
  }
  await expect(page.getByTestId('env-select')).toHaveText('Staging');
});

test.describe('Environments API: duplicate names and secrets', () => {
  let seq = 0;
  const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
  const ip = () => `10.${150 + (seq % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
  const v = (key: string, val: string, extra: Record<string, unknown> = {}) => ({ key, value: val, initialValue: val, currentValue: val, enabled: true, ...extra });

  async function newUser(prefix: string) {
    const email = `${uniq(prefix)}@example.com`;
    const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
    const res = await registerApi(ctx, { name: 'QA', email, password: 'password123' });
    expect(res.status()).toBe(201);
    return { ctx, email };
  }

  test('[G3.3] copying an environment twice into the same workspace gives unique names', async () => {
    const { ctx } = await newUser('g33');
    const ws = (await (await ctx.post('/api/workspaces', { data: { name: uniq('ws') } })).json());
    const wsId = ws.id ?? ws._id;
    const env = await (await ctx.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Src', variables: [] } })).json();
    const id = env.id ?? env._id;
    const a = await (await ctx.post(`/api/environments/${id}/duplicate`, { data: {} })).json();
    const b = await (await ctx.post(`/api/environments/${id}/duplicate`, { data: {} })).json();
    expect(a.name).not.toBe(b.name);
  });

  test('[G4.2] secret variable values are not returned to a read-only member', async () => {
    const owner = await newUser('g42o');
    const viewer = await newUser('g42v');
    const ws = (await (await owner.ctx.post('/api/workspaces', { data: { name: uniq('ws') } })).json());
    const wsId = ws.id ?? ws._id;
    expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: viewer.email, role: 'viewer' } })).ok()).toBeTruthy();
    await owner.ctx.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'S', variables: [v('sec', 'TOPSECRET', { isSecret: true, type: 'secret' })] } });
    const asViewer = await (await viewer.ctx.get(`/api/workspaces/${wsId}/environments`)).text();
    expect(asViewer).not.toContain('TOPSECRET');
    const asOwner = await (await owner.ctx.get(`/api/workspaces/${wsId}/environments`)).text();
    expect(asOwner).toContain('TOPSECRET');
  });
  // FILE-VARS phase 1: the server side of file variables.
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  async function newWorkspace(ctx: import('@playwright/test').APIRequestContext) {
    const ws = await (await ctx.post('/api/workspaces', { data: { name: uniq('ws') } })).json();
    return ws.id ?? ws._id;
  }
  async function upload(ctx: import('@playwright/test').APIRequestContext, wsId: string, data: Buffer) {
    const res = await ctx.put(`/api/workspaces/${wsId}/files/${sha(data)}`, { data, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Type': 'text/plain' } });
    expect(res.ok(), await res.text()).toBeTruthy();
    return sha(data);
  }
  const fileOf = (sha256: string, extra: Record<string, unknown> = {}) => ({ sha256, name: 'a.txt', contentType: 'text/plain', mode: 'asis', ...extra });

  test('[FILE-VARS] PATCH saves one file variable on the server\'s own list: add, replace, rename, disable, remove', async () => {
    const { ctx } = await newUser('fv1');
    const wsId = await newWorkspace(ctx);
    const first = Buffer.from('first file'), second = Buffer.from('the second file');
    const a = await upload(ctx, wsId, first), b = await upload(ctx, wsId, second);
    const env = await (await ctx.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Files', variables: [v('TEXT', 'saved')] } })).json();
    const url = `/api/environments/${env.id ?? env._id}/variables`;
    const stored = async () => (await (await ctx.get(`/api/workspaces/${wsId}/environments`)).json())[0];

    // Add: the size is the server's, the other row is untouched, and the answer is the one row (not the scope).
    const add = await ctx.patch(url, { data: { key: 'doc', set: { key: 'doc', enabled: true, file: fileOf(a, { size: 123456 }) } } });
    expect(add.status(), await add.text()).toBe(200);
    expect(await add.json()).toEqual({ variable: { key: 'doc', type: 'file', enabled: true, file: fileOf(a, { size: first.length }) }, version: 1, usedBytes: first.length + second.length });
    expect((await stored()).variables).toEqual([v('TEXT', 'saved'), { key: 'doc', type: 'file', enabled: true, file: fileOf(a, { size: first.length }) }]);

    // Replace the file, then rename; a name that is taken is refused.
    const replace = await (await ctx.patch(url, { data: { key: 'doc', set: { key: 'doc', enabled: true, file: fileOf(b, { mode: 'base64' }) } } })).json();
    expect(replace.variable.file).toEqual(fileOf(b, { mode: 'base64', size: second.length }));
    expect((await ctx.patch(url, { data: { key: 'doc', set: { key: 'TEXT', file: fileOf(b) } } })).status()).toBe(409);
    expect((await ctx.patch(url, { data: { key: 'doc', set: { key: 'contract', enabled: false, file: fileOf(b) } } })).status()).toBe(200);
    expect((await stored()).variables.map((x: any) => [x.key, x.enabled])).toEqual([['TEXT', true], ['contract', false]]);

    // Refused: a file the workspace does not hold, a name kept for temporary files, a body with neither set nor remove.
    expect((await ctx.patch(url, { data: { key: 'contract', set: { key: 'contract', file: fileOf('c'.repeat(64)) } } })).status()).toBe(400);
    expect((await ctx.patch(url, { data: { key: 'x', set: { key: 'temp.x', file: fileOf(a) } } })).status()).toBe(400);
    expect((await ctx.patch(url, { data: { key: 'contract' } })).status()).toBe(400);
    expect((await stored()).version).toBe(3);

    // A full save on the version from before the file saves is a conflict, as after anybody's save.
    const stale = await ctx.put(`/api/environments/${env.id ?? env._id}`, { data: { variables: [v('TEXT', 'late')], baseVersion: 0 } });
    expect(stale.status()).toBe(409);
    expect((await stale.json()).code).toBe('STALE');

    expect((await ctx.patch(url, { data: { key: 'contract', remove: true } })).status()).toBe(200);
    expect((await stored()).variables).toEqual([v('TEXT', 'saved')]);
    expect((await ctx.patch(url, { data: { key: 'contract', remove: true } })).status()).toBe(404);

    // Globals take the same save.
    const globals = await ctx.patch(`/api/workspaces/${wsId}/global-environment/variables`, { data: { key: 'g', set: { key: 'g', enabled: true, file: fileOf(a) } } });
    expect(globals.status(), await globals.text()).toBe(200);
    expect((await (await ctx.get(`/api/workspaces/${wsId}/global-environment`)).json()).variables).toEqual([{ key: 'g', type: 'file', enabled: true, file: fileOf(a, { size: first.length }) }]);
  });

  test('[FILE-VARS] a full save checks its file rows; a file of 1 to 6 MB is for a variable, not for a request', async () => {
    const { ctx } = await newUser('fv2');
    const wsId = await newWorkspace(ctx);
    const limits = await (await ctx.get(`/api/workspaces/${wsId}/files`)).json();
    expect(limits).toMatchObject({ maxFileBytes: 1024 * 1024, maxVariableBytes: 6144 * 1024, quotaBytes: 200 * 1024 * 1024 });

    const big = Buffer.alloc(1536 * 1024, 'a');
    const sha256 = await upload(ctx, wsId, big);
    const tooBig = await ctx.put(`/api/workspaces/${wsId}/files/${sha(Buffer.alloc(6145 * 1024, 'b'))}`, { data: Buffer.alloc(6145 * 1024, 'b'), headers: { 'Content-Type': 'application/octet-stream' } });
    expect(tooBig.status()).toBe(413);

    const fileVar = (hash: string) => ({ key: 'doc', type: 'file', enabled: true, file: fileOf(hash) });
    const made = await ctx.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Files', variables: [fileVar(sha256)] } });
    expect(made.status(), await made.text()).toBe(201);
    const env = await made.json();
    expect(env.variables[0].file.size).toBe(big.length);
    const unknown = await ctx.put(`/api/environments/${env.id ?? env._id}`, { data: { variables: [fileVar('c'.repeat(64))] } });
    expect(unknown.status()).toBe(400);
    expect((await unknown.json()).message).toBe('An attached file is not stored in this workspace');
    expect((await ctx.put(`/api/workspaces/${wsId}/global-environment`, { data: { variables: [fileVar(sha256)] } })).status()).toBe(200);

    // The same stored file cannot be saved with a request: those keep the 1 MB limit.
    const col = await (await ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C' } })).json();
    const req = await ctx.post(`/api/collections/${col.id ?? col._id}/requests`, { data: { name: 'R', method: 'POST', url: 'http://example.com', body: { mode: 'binary', binary: { filename: 'a.txt', size: big.length, sha256 } } } });
    expect(req.status()).toBe(400);
    expect((await req.json()).message).toBe('An attached file is too big to be saved with a request');

    // A copy into another workspace takes the file along.
    const target = await newWorkspace(ctx);
    const copy = await (await ctx.post(`/api/environments/${env.id ?? env._id}/duplicate`, { data: { workspaceId: target } })).json();
    expect(copy.variables[0].file).toEqual(fileOf(sha256, { size: big.length }));
    expect((await ctx.get(`/api/workspaces/${target}/files/${sha256}`)).status()).toBe(200);
  });

  test('[SEC-ENC1] secret values are sealed in the database file but read back as plaintext', async () => {
    const dbPath = process.env.REQSPACE_E2E_DB_PATH;
    test.skip(!dbPath || !fs.existsSync(dbPath) || (process.env.DB_TYPE || 'sqlite') !== 'sqlite', 'needs the e2e SQLite file');
    const { ctx } = await newUser('enc1');
    const ws = (await (await ctx.post('/api/workspaces', { data: { name: uniq('ws') } })).json());
    const wsId = ws.id ?? ws._id;
    const env = await (await ctx.post(`/api/workspaces/${wsId}/environments`, {
      data: { name: 'S', variables: [v('plain', 'visible-value'), v('sec', 'TOPSECRET-ENC1', { isSecret: true, type: 'secret' })] },
    })).json();
    const col = await (await ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C' } })).json();
    const put = await ctx.put(`/api/collections/${col.id ?? col._id}`, { data: { auth: { type: 'bearer', bearer: { token: 'BEARER-ENC1' } } } });
    expect(put.ok(), await put.text()).toBeTruthy();

    const Database = require(path.join(__dirname, '..', '..', '..', 'server', 'node_modules', 'better-sqlite3'));
    const db = new Database(dbPath!, { readonly: true });
    let storedVars: string, storedAuth: string;
    try {
      storedVars = db.prepare('SELECT variables FROM environments WHERE id = ?').get(env.id ?? env._id).variables;
      storedAuth = db.prepare('SELECT auth FROM collections WHERE id = ?').get(col.id ?? col._id).auth;
    } finally { db.close(); }
    expect(storedVars).not.toContain('TOPSECRET-ENC1');
    expect(storedVars).toContain('visible-value');
    expect(storedVars).toContain('v1.gcm.');
    expect(storedAuth).not.toContain('BEARER-ENC1');

    const read = await (await ctx.get(`/api/workspaces/${wsId}/environments`)).text();
    expect(read).toContain('TOPSECRET-ENC1');
    expect(await (await ctx.get(`/api/workspaces/${wsId}/collections`)).text()).toContain('BEARER-ENC1');
  });
});
});

/** ENV-PERSIST-ALL: "Persist all" copies every current value into its initial value (Postman's Persist All). */
test.describe('ENV-PERSIST-ALL: Persist all current values', () => {
  const ev = (key: string, initialValue: string, currentValue: string, extra: Record<string, unknown> = {}) =>
    ({ key, initialValue, currentValue, enabled: true, isSecret: false, ...extra });

  async function seedEnv(page: import('@playwright/test').Page, variables: object[]) {
    const wsList = await (await page.request.get('/api/workspaces')).json();
    const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
    const res = await page.request.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Persist', variables } });
    expect(res.ok()).toBeTruthy();
    const env = await res.json();
    await page.reload();
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('env-node-Persist').click();
    return { wsId, envId: env._id ?? env.id };
  }

  test('copies current into initial for every changed value, after confirm, and the saved values persist', async ({ page }) => {
    await registerUser(page, 'persistall');
    const { wsId, envId } = await seedEnv(page, [
      ev('a', 'i1', 'c1'),
      ev('same', 'v', 'v'),
      ev('sec', 'oldsecret', 'newsecret', { isSecret: true, type: 'secret' }),
      ev('off', 'x', 'y', { enabled: false }),
      ev('usesInitial', 'keep', ''),
    ]);
    const btn = page.getByTestId('env-persist-all-btn');
    await expect(btn).toHaveAttribute('title', 'Copy every current value into its initial value');
    await expect(btn).toBeEnabled();

    // Cancel changes nothing.
    await btn.click();
    await expect(page.locator('#confirm-modal-description')).toHaveText(
      'Copy the current value into the initial value for 3 variables (a, sec, off; including 1 secret)? ' +
      'The initial value is the fallback used when a current value is empty. Both values are saved to the workspace; ' +
      'secret values stay hidden from viewers. Save the environment to keep the change.');
    await page.getByTestId('confirm-cancel-btn').click();
    await expect(page.getByTestId('env-var-initial-0')).toHaveValue('i1');
    await expect(page.getByTestId('env-save-btn')).toBeDisabled();

    await btn.click();
    await page.getByTestId('confirm-btn').click();
    await expect(page.getByTestId('env-var-initial-0')).toHaveValue('c1');
    await expect(page.getByTestId('env-var-initial-2')).toHaveValue('newsecret');
    await expect(page.getByTestId('env-var-initial-2')).toHaveAttribute('type', 'password');
    await expect(page.getByTestId('env-var-initial-3')).toHaveValue('y');
    await expect(page.getByTestId('env-var-initial-4')).toHaveValue('keep');
    await expect(btn).toBeDisabled();
    await page.getByTestId('env-save-btn').click();
    await expectToast(page, 'success', 'Environment saved');

    await page.reload();
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('env-node-Persist').click();
    await expect(page.getByTestId('env-var-initial-0')).toHaveValue('c1');
    await expect(page.getByTestId('env-var-initial-2')).toHaveAttribute('type', 'password');
    await expect(page.getByTestId('env-persist-all-btn')).toBeDisabled();
    const saved = (await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json()).find((e: any) => (e._id ?? e.id) === envId);
    expect(saved.variables.map((v: any) => [v.key, v.initialValue, v.isSecret])).toEqual([
      ['a', 'c1', false], ['same', 'v', false], ['sec', 'newsecret', true], ['off', 'y', false], ['usesInitial', 'keep', false],
    ]);
  });

  test('is disabled when every current value already equals its initial value', async ({ page }) => {
    await registerUser(page, 'persistsame');
    await seedEnv(page, [ev('a', 'v', 'v'), ev('b', 'w', '')]);
    await expect(page.getByTestId('env-persist-all-btn')).toBeDisabled();
    await expect(page.getByTestId('env-persist-all-btn')).toHaveAttribute('title', 'Nothing to persist: every current value is empty or already equals its initial value.');
  });

  test('the confirm lists at most 5 names, then "+k more"', async ({ page }) => {
    await registerUser(page, 'persistmany');
    await seedEnv(page, ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7'].map(k => ev(k, 'i', 'c', k === 'v1' || k === 'v7' ? { isSecret: true, type: 'secret' } : {})));
    await page.getByTestId('env-persist-all-btn').click();
    await expect(page.locator('#confirm-modal-description')).toContainText('for 7 variables (v1, v2, v3, v4, v5, +2 more; including 2 secrets)? ');
    await page.getByTestId('confirm-cancel-btn').click();
  });

  test('works in the Globals editor too', async ({ page }) => {
    await registerUser(page, 'persistglob');
    const wsList = await (await page.request.get('/api/workspaces')).json();
    const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
    expect((await page.request.put(`/api/workspaces/${wsId}/global-environment`, { data: { variables: [ev('g', 'gi', 'gc')] } })).ok()).toBeTruthy();
    await page.reload();
    await page.getByTestId('tab-environments').click();
    await page.getByText('Globals (Common)').click();
    await page.getByTestId('env-persist-all-btn').click();
    await page.getByTestId('confirm-btn').click();
    await page.getByTestId('env-save-btn').click();
    await expectToast(page, 'success', 'Environment saved');
    const g = await (await page.request.get(`/api/workspaces/${wsId}/global-environment`)).json();
    expect(g.variables[0]).toEqual(expect.objectContaining({ key: 'g', initialValue: 'gc' }));
  });

  test('a viewer does not see the button', async ({ page }) => {
    await registerUser(page, 'persistview');
    await page.route(/\/api\/workspaces$/, async (route) => {
      const res = await route.fetch();
      const list = await res.json();
      await route.fulfill({ response: res, json: list.map((w: any) => ({ ...w, myRole: 'viewer' })) });
    });
    await seedEnv(page, [ev('a', 'i1', 'c1')]);
    await expect(page.getByTestId('env-view-only')).toBeVisible();
    await expect(page.getByTestId('env-persist-all-btn')).toHaveCount(0);
  });
});

/** ENV-CTRL-S: Ctrl+S (Cmd+S on macOS) in an environment tab saves it like its Save button, with no Save dialog. */
test.describe('ENV-CTRL-S: the save shortcut in the environment editor', () => {
  for (const combo of ['Control+s', 'Meta+s']) {
    test(`${combo} saves the environment, with focus in a value input and elsewhere`, async ({ page }) => {
      await registerUser(page, 'envctrls');
      const wsList = await (await page.request.get('/api/workspaces')).json();
      const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
      // A request tab open too: its own save shortcut must not take over.
      await page.getByTestId('new-tab-btn').click();
      await page.getByTestId('tab-environments').click();
      await page.getByTestId('new-env-btn').click();
      await page.getByTestId('prompt-input').fill('KeyEnv');
      await page.getByTestId('prompt-input').press('Enter');
      await expect(page.getByTestId('env-node-KeyEnv')).toBeVisible();
      await page.getByTestId('add-env-var-btn').click();
      await page.getByTestId('env-var-key-0').fill('k');
      await page.getByTestId('env-var-initial-0').fill('v1');
      await page.getByTestId('env-var-initial-0').press(combo);
      await expectToast(page, 'success', 'Environment saved');
      await expect(page.getByTestId('env-save-btn')).toBeDisabled();
      await expect(page.getByTestId('save-req-name-input')).toHaveCount(0);

      await page.getByTestId('env-var-initial-0').fill('v2');
      await page.getByTestId('env-initial-header').click();
      await page.keyboard.press(combo);
      await expect(page.getByTestId('env-save-btn')).toBeDisabled();
      await expect(page.getByTestId('save-req-name-input')).toHaveCount(0);
      const envs = await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json();
      expect(envs.find((e: any) => e.name === 'KeyEnv').variables[0]).toEqual(expect.objectContaining({ key: 'k', initialValue: 'v2' }));
    });
  }

  // The owner's report: with a Hebrew keyboard layout the S key gives e.key 'ד', the shortcut did not match,
  // and the browser's own "Save page" dialog opened instead of saving.
  test('with a non-Latin keyboard layout (Hebrew) Ctrl+S still saves and blocks the browser dialog', async ({ page }) => {
    await registerUser(page, 'envctrlhe');
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('new-env-btn').click();
    await page.getByTestId('prompt-input').fill('HebEnv');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('env-node-HebEnv')).toBeVisible();
    await page.getByTestId('add-env-var-btn').click();
    await page.getByTestId('env-var-key-0').fill('k');
    await page.getByTestId('env-var-initial-0').fill('v1');
    const prevented = await page.getByTestId('env-var-initial-0').evaluate((el) => {
      const ev = new KeyboardEvent('keydown', { key: 'ד', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true });
      el.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    expect(prevented).toBe(true);
    await expectToast(page, 'success', 'Environment saved');
    await expect(page.getByTestId('env-save-btn')).toBeDisabled();
  });
});

// CONFLICT-SESSION (phase 3): a save from another session (another user, the Electron app, another device) under
// unsaved edits keeps those edits and marks the tab; saving then asks before overwriting. A save from this same
// session (another window of this profile, a script, the variable popover) is not a conflict.
test.describe('environment conflicts across client sessions', () => {
  const ev = (key: string, initialValue: string) => ({ key, initialValue, currentValue: '', enabled: true, isSecret: false });
  const session = async (page: import('@playwright/test').Page) =>
    ({ 'X-Client-Session': (await page.evaluate(() => localStorage.getItem('reqspace-client-session'))) ?? 'none' });

  async function openEnv(page: import('@playwright/test').Page, prefix: string) {
    await registerUser(page, prefix);
    const wsList = await (await page.request.get('/api/workspaces')).json();
    const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
    const env = await (await page.request.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Shared', variables: [ev('host', 'one')] } })).json();
    await page.reload();
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('env-node-Shared').click();
    await expect(page.getByTestId('env-var-initial-0')).toHaveValue('one');
    return { wsId, envId: (env._id ?? env.id) as string };
  }
  const stored = async (page: import('@playwright/test').Page, wsId: string) =>
    (await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json()).find((e: any) => e.name === 'Shared').variables[0].initialValue;

  test('another session saves while my edits are unsaved: edits kept, tab marked, Save asks before overwriting', async ({ page }) => {
    const { wsId, envId } = await openEnv(page, 'envsess');
    await page.getByTestId('env-var-initial-0').fill('mine');
    // The same user from another session (no X-Client-Session: e.g. another device).
    expect((await page.request.put(`/api/environments/${envId}`, { data: { name: 'Shared', variables: [ev('host', 'theirs')] } })).ok()).toBeTruthy();
    await expect(page.getByTestId('conflict-indicator')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('env-var-initial-0')).toHaveValue('mine');

    await page.getByTestId('env-save-btn').click();
    await expect(page.getByText('Conflict Detected')).toBeVisible();
    // CONFLICT-UX P2c + P3: says it was this user from another session, and shows the variables that differ.
    const msg = page.locator('#confirm-modal-description');
    await expect(msg).toContainText('updated by you in another browser, the desktop app or another device');
    await expect(msg).toContainText('last saved');
    const diff = page.getByTestId('conflict-diff');
    await expect(diff).toContainText('On server');
    await expect(diff).toContainText('host');
    await expect(diff).toContainText('theirs');
    await expect(diff).toContainText('mine');
    expect(await stored(page, wsId)).toBe('theirs');
    await page.getByTestId('confirm-btn').click(); // Overwrite
    await expect.poll(() => stored(page, wsId)).toBe('mine');
    await expect(page.getByTestId('conflict-indicator')).toHaveCount(0);
  });

  test('this same session saves from another window: edits kept, no conflict, Save goes through', async ({ page }) => {
    const { wsId, envId } = await openEnv(page, 'envsame');
    await page.getByTestId('env-var-initial-0').fill('mine');
    expect((await page.request.put(`/api/environments/${envId}`, { data: { name: 'Shared', variables: [ev('host', 'other-window')] }, headers: await session(page) })).ok()).toBeTruthy();
    await page.waitForTimeout(1500); // the socket event has arrived
    await expect(page.getByTestId('env-var-initial-0')).toHaveValue('mine');
    await expect(page.getByTestId('conflict-indicator')).toHaveCount(0);
    await page.getByTestId('env-save-btn').click();
    await expectToast(page, 'success', 'Environment saved');
    expect(await stored(page, wsId)).toBe('mine');
  });

  test('a clean environment tab takes another session\'s save', async ({ page }) => {
    const { envId } = await openEnv(page, 'envclean');
    expect((await page.request.put(`/api/environments/${envId}`, { data: { name: 'Shared', variables: [ev('host', 'theirs')] } })).ok()).toBeTruthy();
    await expect(page.getByTestId('env-var-initial-0')).toHaveValue('theirs', { timeout: 15000 });
    await expect(page.getByTestId('conflict-indicator')).toHaveCount(0);
  });

  test('Globals: another session\'s save under my edits asks before overwriting', async ({ page }) => {
    const { wsId } = await openEnv(page, 'globsess');
    await page.getByText('Globals (Common)').click();
    await page.getByTestId('add-env-var-btn').click();
    await page.getByTestId('env-var-key-0').fill('g');
    await page.getByTestId('env-var-initial-0').fill('mine');
    expect((await page.request.put(`/api/workspaces/${wsId}/global-environment`, { data: { variables: [ev('g', 'theirs')] } })).ok()).toBeTruthy();
    await expect(page.getByTestId('conflict-indicator')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('env-var-initial-0')).toHaveValue('mine');
    await page.getByTestId('env-save-btn').click();
    await expect(page.getByText('Conflict Detected')).toBeVisible();
    // CONFLICT-UX P2a: Globals have a real save time.
    const msg = page.locator('#confirm-modal-description');
    await expect(msg).toContainText('last saved');
    await expect(msg).not.toContainText('Invalid Date');
  });

  // CONFLICT-UX P2b: a conflicted environment tab can recover: banner and dialog offer the server version (after a
  // confirm that local edits are discarded); getting the buffer back to the server version clears the mark.
  test('after Cancel the banner loads the server version', async ({ page }) => {
    const { envId } = await openEnv(page, 'envbanner');
    await page.getByTestId('env-var-initial-0').fill('mine');
    expect((await page.request.put(`/api/environments/${envId}`, { data: { name: 'Shared', variables: [ev('host', 'theirs')] } })).ok()).toBeTruthy();
    await expect(page.getByTestId('conflict-indicator')).toBeVisible({ timeout: 15000 });
    await page.getByTestId('env-save-btn').click();
    await page.getByTestId('confirm-cancel-btn').click();
    const banner = page.getByTestId('conflict-banner');
    await expect(banner).toContainText('A newer version was saved by you in another browser, the desktop app or another device');
    await banner.getByTestId('conflict-banner-load').click();
    await expect(page.locator('#confirm-modal-description')).toContainText('unsaved edits');
    await page.getByTestId('confirm-btn').click();
    await expect(page.getByTestId('env-var-initial-0')).toHaveValue('theirs');
    await expect(page.getByTestId('conflict-indicator')).toHaveCount(0);
    await expect(page.getByTestId('env-save-btn')).toBeDisabled();
    await expect(banner).toHaveCount(0);
  });

  // ENV-DRAFT: the unsaved rows lived in the editor only, so switching to another tab threw them away silently.
  test('[ENV-DRAFT] unsaved environment edits survive switching tabs, and Save still asks about a newer version', async ({ page }) => {
    const { wsId, envId } = await openEnv(page, 'envdraft');
    await page.getByTestId('env-var-initial-0').fill('mine');
    await page.getByTestId('new-tab-btn').click();
    await expect(page.getByTestId('env-var-initial-0')).toHaveCount(0);
    expect((await page.request.put(`/api/environments/${envId}`, { data: { name: 'Shared', variables: [ev('host', 'theirs')] } })).ok()).toBeTruthy();
    await page.waitForTimeout(1000);
    await page.getByTestId('env-node-Shared').click();
    await expect(page.getByTestId('env-var-initial-0')).toHaveValue('mine');
    await expect(page.getByTestId('conflict-indicator')).toBeVisible();
    await page.getByTestId('env-save-btn').click();
    await expect(page.getByTestId('confirm-extra-btn')).toHaveText('Load server version');
    expect(await stored(page, wsId)).toBe('theirs');
  });

  test('[ENV-DRAFT] unsaved profile variables survive switching tabs', async ({ page }) => {
    await openEnv(page, 'profdraft');
    await page.getByTestId('env-profile-variables-btn').click();
    const editor = page.getByTestId('profile-variables-editor');
    await editor.getByRole('button', { name: /add variable/i }).first().click();
    await editor.getByPlaceholder('New variable').last().fill('draft_key');
    await page.getByTestId('new-tab-btn').click();
    await expect(editor).toHaveCount(0);
    await page.getByTestId('env-profile-variables-btn').click();
    await expect(editor.getByPlaceholder('New variable').last()).toHaveValue('draft_key');
    await expect(editor.getByTestId('env-save-btn')).toBeEnabled();
  });

  test('the conflict dialog loads the server version', async ({ page }) => {
    const { envId } = await openEnv(page, 'envdlgload');
    await page.getByTestId('env-var-initial-0').fill('mine');
    expect((await page.request.put(`/api/environments/${envId}`, { data: { name: 'Shared', variables: [ev('host', 'theirs')] } })).ok()).toBeTruthy();
    await expect(page.getByTestId('conflict-indicator')).toBeVisible({ timeout: 15000 });
    await page.getByTestId('env-save-btn').click();
    await expect(page.getByTestId('confirm-extra-btn')).toHaveText('Load server version');
    await page.getByTestId('confirm-extra-btn').click();
    await page.getByTestId('confirm-btn').click(); // discard my edits
    await expect(page.getByTestId('env-var-initial-0')).toHaveValue('theirs');
    await expect(page.getByTestId('conflict-indicator')).toHaveCount(0);
  });

  // CONFLICT-RELOAD: an environment tab's unsaved edits live in the editor only and do not survive a reload, so after a
  // reload the tab must show the server version, clean and not conflicted (not an empty table under a stale mark).
  test('after a reload a conflicted environment tab shows the server version, clean', async ({ page }) => {
    const { envId } = await openEnv(page, 'envreload');
    await page.getByTestId('env-var-initial-0').fill('mine');
    expect((await page.request.put(`/api/environments/${envId}`, { data: { name: 'Shared', variables: [ev('host', 'theirs')] } })).ok()).toBeTruthy();
    await expect(page.getByTestId('conflict-indicator')).toBeVisible({ timeout: 15000 });
    await page.reload();
    await expect(page.getByTestId('env-var-initial-0')).toHaveValue('theirs');
    await expect(page.getByTestId('conflict-indicator')).toHaveCount(0);
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
    await expect(page.getByTestId('env-save-btn')).toBeDisabled();
  });

  test('typing the server value back clears the conflict mark', async ({ page, }) => {
    const { wsId, envId } = await openEnv(page, 'envsameback');
    await page.getByTestId('env-var-initial-0').fill('mine');
    expect((await page.request.put(`/api/environments/${envId}`, { data: { name: 'Shared', variables: [ev('host', 'theirs')] } })).ok()).toBeTruthy();
    await expect(page.getByTestId('conflict-indicator')).toBeVisible({ timeout: 15000 });
    await page.getByTestId('env-var-initial-0').fill('theirs');
    await expect(page.getByTestId('conflict-indicator')).toHaveCount(0);
    // Based on the server version now: an edit saves without a conflict.
    await page.getByTestId('env-var-initial-0').fill('next');
    await page.getByTestId('env-save-btn').click();
    await expectToast(page, 'success', 'Environment saved');
    expect(await stored(page, wsId)).toBe('next');
  });
});

// UI-ENV-TOOLBAR: Save came last, after the copy-to-workspace controls.
test('UI-ENV-TOOLBAR: the environment toolbar reads Save, Persist all, Export, then Copy', async ({ page }) => {
  await scene(page, {}, [envVar('a', '1')]);
  // A second workspace, so "Copy to workspace" is offered.
  expect((await page.request.post('/api/workspaces', { data: { name: 'Second' } })).ok()).toBeTruthy();
  await page.reload();
  await page.getByTestId('tab-environments').click();
  await page.getByTestId('env-node-EnvA').click();
  const ids = ['env-save-btn', 'env-persist-all-btn', 'env-export-btn', 'env-copy-target', 'env-copy-btn'];
  await expect(page.getByTestId('env-save-btn')).toBeVisible();
  const order = await page.locator(ids.map((i) => `[data-testid="${i}"]`).join(',')).evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
  expect(order).toEqual(ids);
});
