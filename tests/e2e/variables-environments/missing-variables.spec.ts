import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { registerUser, createCollectionUi, addViaMenu, treeNode, openNodeMenu, apiAs, selectWorkspace, activeWorkspaceId } from '../helpers';
import { mockServer, scene } from '../scene';

async function openMissingModal(page: Page, names: string | string[]) {
  const list = ([] as string[]).concat(names);
  const name = list[0];
  await page.route('https://mvt.example.test/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
  await createCollectionUi(page, 'MVT Col');
  await addViaMenu(page, 'MVT Col', 'new-request', 'One');
  await treeNode(page, 'One').click();
  await page.getByTestId('request-url-input').fill(`https://mvt.example.test/${list.map((n) => `{{${n}}}`).join('/')}`);
  await page.getByTestId('request-save-btn').click();
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
  await openNodeMenu(page, 'MVT Col');
  await page.getByTestId('action-menu-run-collection').click();
  await page.getByTestId('collection-runner-run-btn').click();
  const dialog = page.getByTestId('missing-variables-modal');
  await expect(dialog).toContainText(name);
  return dialog;
}

test('missing variable scope defaults to Personal', async ({ page }) => {
  await registerUser(page, 'mvt1');
  const dialog = await openMissingModal(page, 'seg');
  await expect(dialog.getByLabel('Scope for seg')).toHaveValue('profile');
});

test('missing variable can be created in a chosen environment', async ({ page }) => {
  const email = await registerUser(page, 'mvt2');
  const wsId = await activeWorkspaceId(page);
  const api = await apiAs(email);
  for (const name of ['Alpha', 'Beta']) {
    const res = await api.post(`/api/workspaces/${wsId}/environments`, { data: { name, variables: [] } });
    expect(res.ok()).toBeTruthy();
  }
  await page.reload();
  await expect(page.getByTestId('workspace-select')).toBeVisible();

  const dialog = await openMissingModal(page, 'seg');
  await dialog.getByLabel('Scope for seg').selectOption('environment');
  await dialog.getByLabel('Environment for seg').selectOption({ label: 'Beta' });
  await page.getByTestId('missing-var-value-seg').fill('v1');
  await page.getByTestId('missing-variables-create').click();
  await expect(dialog).toHaveCount(0);

  const envs = await (await api.get(`/api/workspaces/${wsId}/environments`)).json();
  const keys = (n: string) => envs.find((e: any) => e.name === n).variables.map((v: any) => v.key);
  expect(keys('Beta')).toContain('seg');
  expect(keys('Alpha')).not.toContain('seg');
  await api.dispose();
});

test('missing variable can be created in the global environment', async ({ page }) => {
  const email = await registerUser(page, 'mvt3');
  const wsId = await activeWorkspaceId(page);
  const dialog = await openMissingModal(page, 'seg');
  await dialog.getByLabel('Scope for seg').selectOption('global');
  await page.getByTestId('missing-var-value-seg').fill('g1');
  await page.getByTestId('missing-variables-create').click();
  await expect(dialog).toHaveCount(0);

  const api = await apiAs(email);
  const g = await (await api.get(`/api/workspaces/${wsId}/global-environment`)).json();
  expect(g.variables.map((v: any) => v.key)).toContain('seg');
  await api.dispose();
});

test('viewer: missing-variable modal offers Personal only', async ({ page, browser }) => {
  const ownerEmail = await registerUser(page, 'mvowner');
  const wsId = await activeWorkspaceId(page);
  const owner = await apiAs(ownerEmail);
  expect((await owner.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'MV Env', variables: [] } })).ok()).toBeTruthy();
  const col = await (await owner.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'MVV Col' } })).json();
  const made = await owner.post(`/api/collections/${col.id ?? col._id}/requests`, { data: { name: 'MVV Req', method: 'GET', url: 'https://mvv.example.test/{{viewerVar}}' } });
  expect(made.ok()).toBeTruthy();

  const viewerPage = await browser.newPage();
  const viewerEmail = await registerUser(viewerPage, 'mvviewer');
  expect((await owner.post(`/api/workspaces/${wsId}/members`, { data: { email: viewerEmail, role: 'viewer' } })).ok()).toBeTruthy();
  await viewerPage.reload();
  await expect(viewerPage.getByTestId('workspace-select')).toBeVisible();
  await selectWorkspace(viewerPage, wsId);

  await viewerPage.route('https://mvv.example.test/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
  await viewerPage.getByTestId('node-MVV Col').click();
  await viewerPage.getByTestId('node-MVV Req').click();
  await viewerPage.getByTestId('request-send-btn').click();

  const scope = viewerPage.getByLabel('Scope for viewerVar');
  await expect(scope).toHaveValue('profile');
  for (const s of ['environment', 'collection', 'global']) {
    await expect(scope.locator(`option[value="${s}"]`)).toBeDisabled();
  }
  await expect(viewerPage.getByTestId('missing-variables-modal')).toContainText('view-only access');
  await viewerPage.close();
});

test('editor: the missing-variable modal can still save into a shared environment', async ({ page, browser }) => {
  const ownerEmail = await registerUser(page, 'mveowner');
  const wsId = await activeWorkspaceId(page);
  const owner = await apiAs(ownerEmail);
  const env = await (await owner.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'MVE Env', variables: [] } })).json();
  const col = await (await owner.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'MVE Col' } })).json();
  expect((await owner.post(`/api/collections/${col.id ?? col._id}/requests`, { data: { name: 'MVE Req', method: 'GET', url: 'https://mve.example.test/{{edVar}}' } })).ok()).toBeTruthy();

  const editorPage = await browser.newPage();
  const editorEmail = await registerUser(editorPage, 'mveditor');
  expect((await owner.post(`/api/workspaces/${wsId}/members`, { data: { email: editorEmail, role: 'editor' } })).ok()).toBeTruthy();
  await editorPage.reload();
  await selectWorkspace(editorPage, wsId);
  await editorPage.route('https://mve.example.test/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
  await editorPage.getByTestId('node-MVE Col').click();
  await editorPage.getByTestId('node-MVE Req').click();
  await editorPage.getByTestId('request-send-btn').click();
  const dialog = editorPage.getByTestId('missing-variables-modal');
  await expect(dialog).not.toContainText('view-only access');
  await dialog.getByLabel('Scope for edVar').selectOption('environment');
  await editorPage.getByTestId('missing-var-value-edVar').fill('e1');
  await editorPage.getByTestId('missing-variables-create').click();
  await expect(dialog).toHaveCount(0);
  const envs = await (await owner.get(`/api/workspaces/${wsId}/environments`)).json();
  expect(envs.find((e: any) => (e.id ?? e._id) === (env.id ?? env._id)).variables.map((v: any) => v.key)).toEqual(['edVar']);
  await editorPage.close();
  await owner.dispose();
});

test('viewer: a value entered in the missing-variable modal is saved to the profile on the server, sent, and not asked again', async ({ page, browser }) => {
  const ownerEmail = await registerUser(page, 'mvpowner');
  const wsId = await activeWorkspaceId(page);
  const owner = await apiAs(ownerEmail);
  const env = await (await owner.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'MVP Env', variables: [] } })).json();
  const col = await (await owner.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'MVP Col' } })).json();
  expect((await owner.post(`/api/collections/${col.id ?? col._id}/requests`, { data: { name: 'MVP Req', method: 'GET', url: 'https://mvp.example.test/{{viewerToken}}' } })).ok()).toBeTruthy();

  const viewerPage = await browser.newPage();
  const viewerEmail = await registerUser(viewerPage, 'mvpviewer');
  const viewer = await apiAs(viewerEmail);
  // An existing profile variable must survive the modal's save.
  expect((await viewer.put('/api/user-profile-variables', { data: { variables: [{ key: 'keepMe', value: 'k1' }] } })).ok()).toBeTruthy();
  expect((await owner.post(`/api/workspaces/${wsId}/members`, { data: { email: viewerEmail, role: 'viewer' } })).ok()).toBeTruthy();
  await viewerPage.reload();
  await selectWorkspace(viewerPage, wsId);

  const sent: string[] = [];
  await viewerPage.route('https://mvp.example.test/**', (route) => { sent.push(route.request().url()); return route.fulfill({ status: 200, body: 'ok' }); });
  await viewerPage.getByTestId('node-MVP Col').click();
  await viewerPage.getByTestId('node-MVP Req').click();
  await viewerPage.getByTestId('request-send-btn').click();
  const dialog = viewerPage.getByTestId('missing-variables-modal');
  await expect(dialog.getByLabel('Scope for viewerToken')).toHaveValue('profile');
  await viewerPage.getByTestId('missing-var-value-viewerToken').fill('tok123');
  await viewerPage.getByTestId('missing-variables-create').click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => sent).toEqual(['https://mvp.example.test/tok123']);

  const profile = await (await viewer.get('/api/user-profile-variables')).json();
  expect(profile.variables.map((v: any) => [v.key, v.value])).toEqual([['keepMe', 'k1'], ['viewerToken', 'tok123']]);
  const envs = await (await owner.get(`/api/workspaces/${wsId}/environments`)).json();
  expect(envs.find((e: any) => (e.id ?? e._id) === (env.id ?? env._id)).variables).toEqual([]);

  await viewerPage.getByTestId('request-send-btn').click();
  await expect.poll(() => sent.length).toBe(2);
  await expect(dialog).toHaveCount(0);

  // A fresh session (another browser) has it from the server too.
  const other = await browser.newPage();
  await other.goto('/login');
  await other.getByTestId('login-email').fill(viewerEmail);
  await other.getByTestId('login-password').fill('password123');
  await other.getByTestId('login-submit').click();
  await other.getByTestId('tab-environments').click();
  await other.getByTestId('env-profile-variables-btn').click();
  const editor = other.getByTestId('profile-variables-editor');
  await expect(editor.getByPlaceholder('New variable').nth(1)).toHaveValue('viewerToken');
  await expect(editor.getByPlaceholder('Value').nth(1)).toHaveValue('tok123');
  await other.close();
  await viewerPage.close();
  await owner.dispose();
  await viewer.dispose();
});

test.describe('missing-variable modal UX', () => {
  test('sending a request with an undefined {{variable}} asks about it, and Run Anyway is remembered', async ({ page }) => {
    await registerUser(page, 'missingvar');
    let hits = 0;
    await page.route('https://mv.example.test/**', (route) => { hits++; return route.fulfill({ status: 200, body: 'ok' }); });
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://mv.example.test/{{phoneNumber}}');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('missing-variables-modal')).toBeVisible();
    await expect(page.getByTestId('missing-var-phoneNumber')).toBeVisible();
    await page.getByRole('button', { name: 'Run Anyway' }).click();
    await expect.poll(() => hits).toBe(1);
    await page.getByTestId('request-send-btn').click();
    await expect.poll(() => hits).toBe(2);
    await expect(page.getByTestId('missing-variables-modal')).toHaveCount(0);
  });
});

test('[I3.6] a URL with an unresolved {{variable}} is flagged in the console', async ({ page }) => {
  await mockServer(page);
  await scene(page, { url: 'https://mock.test/x/{{nope_undefined}}' });
  await page.getByTestId('console-toggle-btn').click();
  await page.getByTestId('request-send-btn').click();
  await page.getByRole('button', { name: 'Run Anyway' }).click();
  await expect(page.getByTestId('console-unresolved-var').first()).toBeVisible();
});

test('QA-Q5: a variable defined in an inactive environment offers to activate it and run', async ({ page }) => {
  const email = await registerUser(page, 'mvt5');
  const wsId = await activeWorkspaceId(page);
  const api = await apiAs(email);
  const env = await (await api.post(`/api/workspaces/${wsId}/environments`, {
    data: { name: 'Staging', variables: [{ key: 'seg', initialValue: 'v', currentValue: 'v', type: 'default', enabled: true }] },
  })).json();
  await page.reload();
  await expect(page.getByTestId('workspace-select')).toBeVisible();
  await expect(page.getByTestId('env-select')).toHaveAttribute('data-value', '');

  const dialog = await openMissingModal(page, 'seg');
  await expect(dialog.getByTestId('missing-var-activate-env')).toContainText('Use Staging and send');
  await expect(dialog.getByTestId('missing-variables-create')).toHaveCount(0); // the create form is collapsed behind the recommendation
  await dialog.getByTestId('missing-var-activate-env').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('env-select')).toHaveAttribute('data-value', env.id ?? env._id);
  await api.dispose();
});

test('[UI-F05] one recommendation names the environment that defines ALL missing variables; one click activates it with no second dialog', async ({ page }) => {
  const email = await registerUser(page, 'mvf5');
  const wsId = await activeWorkspaceId(page);
  const api = await apiAs(email);
  const v = (key: string) => ({ key, initialValue: 'v', currentValue: 'v', type: 'default', enabled: true });
  await api.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Local', variables: [v('baseUrl')] } });
  const staging = await (await api.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Staging', variables: [v('baseUrl'), v('cursor')] } })).json();
  await page.reload();
  await expect(page.getByTestId('env-select')).toHaveAttribute('data-value', '');

  const dialog = await openMissingModal(page, ['baseUrl', 'cursor']);
  await expect(dialog.getByTestId('missing-var-activate-env')).toHaveText(/Use Staging and send/);
  await expect(dialog).toContainText('Staging defines both variables');
  await expect(dialog).toContainText('Also possible: Local defines baseUrl only');
  await dialog.getByText('Or create these variables yourself').click();
  await expect(dialog.getByTestId('missing-variables-create')).toBeVisible();
  await dialog.getByText('Or create these variables yourself').click();
  await dialog.getByTestId('missing-var-activate-env').click();
  await expect(page.getByTestId('env-select')).toHaveAttribute('data-value', staging.id ?? staging._id);
  await expect(page.getByTestId('missing-variables-modal')).toHaveCount(0);
  await api.dispose();
});

test('[UI-P1-1] with no environment defining the variables there is no Details toggle; the form and Create & Run stay reachable', async ({ page }) => {
  await registerUser(page, 'mvp11');
  const dialog = await openMissingModal(page, ['nobodyDefinesThis']);
  await expect(dialog.locator('summary')).toHaveCount(0);
  await expect(dialog.locator('details')).toHaveCount(0);
  await expect(dialog.getByTestId('missing-variables-create')).toBeVisible();
});
