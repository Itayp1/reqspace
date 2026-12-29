import { test, expect, type Page } from '../fixtures';
import { selectWorkspace, expectWorkspaceListed, registerUser, openNewWorkspace, apiAs, activeWorkspaceId, openEmailForm, acceptInvites, expandNode } from '../helpers';
import { mockServer, scene } from '../scene';

/**
 * Profile variables are the user's own values (phone, email, ...) and must
 * follow them into every workspace. This pins that contract across a real
 * workspace switch.
 */
test.describe('Profile variables across workspaces', () => {
  test.describe.configure({ mode: 'serial' });

  const ts = Date.now();
  const EMAIL = `profilews_${ts}@example.com`;
  const WS_A = `Profile WS A ${ts}`;
  const WS_B = `Profile WS B ${ts}`;
  const PHONE = '050-1234567';

  async function login(page: Page) {
    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill(EMAIL);
    await page.getByTestId('login-password').fill('password123');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
  }

  async function openEditor(page: Page) {
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('env-profile-variables-btn').click();
    const editor = page.getByTestId('profile-variables-editor');
    await expect(editor).toBeVisible();
    return editor;
  }

  async function addVar(page: Page, editor: ReturnType<Page['getByTestId']>, key: string, value: string) {
    await editor.getByRole('button', { name: 'Add Variable' }).click();
    await editor.getByPlaceholder('New variable').last().fill(key);
    await editor.getByPlaceholder('Value').last().fill(value);
    // Wait for the save to land: leaving the page mid-request would abort it.
    const saved = page.waitForResponse((r) => r.url().includes('/user-profile-variables') && r.request().method() === 'PUT');
    await editor.getByRole('button', { name: 'Save' }).click();
    await saved;
  }

  /** Sends GET https://<host>/ping where host comes from `{{varName}}` and returns the URL actually requested. */
  async function sentUrl(page: Page, template: string, matchHost: string) {
    await page.route(`https://${matchHost}/**`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
    await page.getByTestId('tab-collections').click();
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill(template);
    const sent = page.waitForRequest((r) => r.url().includes(matchHost));
    await page.getByTestId('request-send-btn').click();
    return (await sent).url();
  }

  test('set up two workspaces and a profile variable in A', async ({ page }) => {
    await registerUser(page, 'profilews', 'Profile WS User', EMAIL);

    for (const name of [WS_A, WS_B]) {
      await openNewWorkspace(page);
      await page.getByTestId('prompt-input').fill(name);
      await page.getByTestId('prompt-submit').click();
      await expectWorkspaceListed(page, name);
    }
    await selectWorkspace(page, { label: WS_A });

    const profile = await openEditor(page);
    await addVar(page, profile, 'myphone', PHONE);

  });

  test('the profile variable is still there, with its value, after switching workspace', async ({ page }) => {
    await login(page);
    await selectWorkspace(page, { label: WS_B });
    await expect(page.getByTestId('workspace-select')).toHaveText(WS_B);

    const editor = await openEditor(page);
    await expect(editor.getByPlaceholder('New variable').first()).toHaveValue('myphone');
    await expect(editor.getByPlaceholder('Value').first()).toHaveValue(PHONE);
  });

  test('the profile variable resolves in a request sent from the other workspace', async ({ page }) => {
    await login(page);
    await selectWorkspace(page, { label: WS_B });
    await expect(page.getByTestId('workspace-select')).toHaveText(WS_B);

    const url = await sentUrl(page, 'https://profile-phone.example.com/ping?tel={{myphone}}', 'profile-phone.example.com');
    expect(url).toContain(`tel=${PHONE}`);
  });

  test('profile variable edits made in B are visible back in A', async ({ page }) => {
    await login(page);
    await selectWorkspace(page, { label: WS_B });
    await expect(page.getByTestId('workspace-select')).toHaveText(WS_B);

    const editor = await openEditor(page);
    await addVar(page, editor, 'myemail', 'me@profile.example.com');

    await selectWorkspace(page, { label: WS_A });
    await expect(page.getByTestId('workspace-select')).toHaveText(WS_A);
    const inA = await openEditor(page);
    await expect(inA.getByPlaceholder('New variable').nth(0)).toHaveValue('myphone');
    await expect(inA.getByPlaceholder('Value').nth(0)).toHaveValue(PHONE);
    await expect(inA.getByPlaceholder('New variable').nth(1)).toHaveValue('myemail');
    await expect(inA.getByPlaceholder('Value').nth(1)).toHaveValue('me@profile.example.com');
  });
});

test.describe('viewer', () => {
  // The viewer's direct API writes to shared environments are refused on purpose.
  test.use({ allowFpErrors: [/server-auth|status code 403/] });
  test('viewer of a shared workspace: own profile variables are editable and kept on the server; shared environments are read-only', async ({ page, browser }) => {
    const ownerEmail = await registerUser(page, 'pvowner');
    const wsId = await activeWorkspaceId(page);
    const owner = await apiAs(ownerEmail);
    const env = await (await owner.post(`/api/workspaces/${wsId}/environments`, {
      data: { name: 'PV Shared', variables: [{ key: 'base', initialValue: 'b', currentValue: 'b', type: 'default', enabled: true }] },
    })).json();
    const envId = env.id ?? env._id;

    const viewerPage = await browser.newPage();
    const viewerEmail = await registerUser(viewerPage, 'pvviewer');
    const ownWsId = await activeWorkspaceId(viewerPage);
    expect((await owner.post(`/api/workspaces/${wsId}/members`, { data: { email: viewerEmail, role: 'viewer' } })).ok()).toBeTruthy();
    await acceptInvites(viewerPage.request);
    await viewerPage.reload();
    await selectWorkspace(viewerPage, wsId);

    const openProfile = async (p: Page) => {
      await p.getByTestId('tab-environments').click();
      await p.getByTestId('env-profile-variables-btn').click();
      const editor = p.getByTestId('profile-variables-editor');
      await expect(editor).toBeVisible();
      return editor;
    };
    const viewer = await apiAs(viewerEmail);
    const serverVars = async () => ((await (await viewer.get('/api/user-profile-variables')).json()).variables as any[]).map((v) => [v.key, v.value]);

    // Create
    let editor = await openProfile(viewerPage);
    await editor.getByRole('button', { name: 'Add Variable' }).click();
    await editor.getByPlaceholder('New variable').last().fill('vphone');
    await editor.getByPlaceholder('Value').last().fill('111');
    await editor.getByRole('button', { name: 'Add Variable' }).click();
    await editor.getByPlaceholder('New variable').last().fill('vmail');
    await editor.getByPlaceholder('Value').last().fill('a@b.c');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect.poll(serverVars).toEqual([['vphone', '111'], ['vmail', 'a@b.c']]);
    // Edit + delete
    await editor.getByPlaceholder('Value').first().fill('222');
    await editor.getByRole('button', { name: 'Remove variable' }).nth(1).click();
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect.poll(serverVars).toEqual([['vphone', '222']]);

    // Persisted: after reload, in the viewer's own workspace, and in another browser session.
    await viewerPage.reload();
    await selectWorkspace(viewerPage, ownWsId);
    editor = await openProfile(viewerPage);
    await expect(editor.getByPlaceholder('New variable')).toHaveCount(1);
    await expect(editor.getByPlaceholder('Value').first()).toHaveValue('222');
    const other = await browser.newPage();
    await other.goto('/login');
    await openEmailForm(other);
    await other.getByTestId('login-email').fill(viewerEmail);
    await other.getByTestId('login-password').fill('password123');
    await other.getByTestId('login-submit').click();
    await expect((await openProfile(other)).getByPlaceholder('Value').first()).toHaveValue('222');
    await other.close();

    // Shared environments: the server refuses changes, and the UI does not offer them.
    expect((await viewer.put(`/api/environments/${envId}`, { data: { name: 'x', variables: [] } })).status()).toBe(403);
    expect((await viewer.delete(`/api/environments/${envId}`)).status()).toBe(403);
    expect((await viewer.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'y', variables: [] } })).status()).toBe(403);
    expect((await viewer.put(`/api/workspaces/${wsId}/global-environment`, { data: { variables: [] } })).status()).toBe(403);
    await selectWorkspace(viewerPage, wsId);
    await viewerPage.getByTestId('tab-environments').click();
    await expect(viewerPage.getByTestId('env-node-PV Shared')).toBeVisible();
    await expect(viewerPage.getByTestId('new-env-btn')).toHaveCount(0);
    await viewerPage.getByRole('button', { name: 'Actions for PV Shared' }).click();
    await expect(viewerPage.getByRole('menuitem', { name: 'Rename' })).toHaveCount(0);
    await expect(viewerPage.getByRole('menuitem', { name: 'Delete' })).toHaveCount(0);
    await viewerPage.keyboard.press('Escape');
    await viewerPage.getByTestId('env-node-PV Shared').click();
    await expect(viewerPage.getByTestId('env-var-key-0')).toHaveValue('base');
    await expect(viewerPage.getByTestId('env-save-btn')).toHaveCount(0);
    await expect(viewerPage.getByTestId('add-env-var-btn')).toHaveCount(0);
    await viewerPage.close();
    await owner.dispose();
    await viewer.dispose();
  });
});

/**
 * [PV-EDIT-DURING-SAVE] A value typed while a Save is still in flight used to be overwritten when the save's answer
 * arrived (the editor replaced its rows with the server's list), so the edit was lost without a word.
 */
test('[PV-EDIT-DURING-SAVE] an edit typed while a save is in flight is kept and can be saved', async ({ page }) => {
  const email = await registerUser(page, 'pvinflight');
  const api = await apiAs(email);
  const serverVars = async () => ((await (await api.get('/api/user-profile-variables')).json()).variables as any[]).map((v) => [v.key, v.value]);
  // Hold the first save's answer until the edit below is typed.
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let puts = 0;
  await page.route('**/api/user-profile-variables', async (route) => {
    if (route.request().method() !== 'PUT' || ++puts > 1) return route.fallback();
    const res = await route.fetch();
    await held;
    await route.fulfill({ response: res });
  });

  await page.getByTestId('tab-environments').click();
  await page.getByTestId('env-profile-variables-btn').click();
  const editor = page.getByTestId('profile-variables-editor');
  await editor.getByRole('button', { name: 'Add Variable' }).click();
  await editor.getByPlaceholder('New variable').last().fill('vphone');
  await editor.getByPlaceholder('Value').last().fill('111');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect.poll(serverVars).toEqual([['vphone', '111']]); // stored; the answer is not delivered yet

  await editor.getByPlaceholder('Value').first().fill('222');
  release();
  await expect(page.getByTestId('toast-success')).toContainText('Personal variables saved');
  await expect(editor.getByPlaceholder('Value').first()).toHaveValue('222');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect.poll(serverVars).toEqual([['vphone', '222']]);
  await api.dispose();
});

test('[PERSONAL-SET] a value a script saved is not undone by saving another, unsaved row', async ({ page }) => {
  await mockServer(page);
  await scene(page, { testScript: "pm.environment.set('token', 'from-script');" });
  const url = '/api/user-profile-variables';
  const saved = async () => ((await (await page.request.get(url)).json()).variables as any[]).map((v) => [v.key, v.value]);
  expect((await page.request.put(url, { data: { variables: [{ key: 'token', value: 'old', enabled: true }, { key: 'phone', value: '1', enabled: true }] } })).ok()).toBeTruthy();
  const loaded = page.waitForResponse((r) => r.url().includes(url) && r.request().method() === 'GET');
  await page.reload();
  await loaded;
  const editor = page.getByTestId('profile-variables-editor');
  const openEditor = async () => { await page.getByTestId('tab-environments').click(); await page.getByTestId('env-profile-variables-btn').click(); };
  await openEditor();
  await editor.getByPlaceholder('Value').nth(1).fill('2');
  await page.getByTestId('tab-collections').click();
  await expandNode(page, 'Col');
  await page.getByTestId('node-Req').click();
  await page.getByTestId('request-send-btn').click();
  await expect.poll(saved).toEqual([['token', 'from-script'], ['phone', '1']]);
  await openEditor();
  await expect(editor.getByPlaceholder('Value').first()).toHaveValue('from-script');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect.poll(saved).toEqual([['token', 'from-script'], ['phone', '2']]);
});
