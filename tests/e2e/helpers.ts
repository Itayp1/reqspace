import { expect, type Page, type Locator, type APIRequestContext, request as playwrightRequest } from '@playwright/test';
import { API_URL, registerApi } from './fixtures';

/**
 * Registers a fresh account and lands on the app with its personal workspace. Goes through the API
 * (the session cookie lands in the page's context) so the SPA loads once instead of twice and no
 * form is filled; pass fixedEmail when later tests log back in with it.
 */
export async function registerUser(page: Page, prefix: string, name = 'Test User', fixedEmail?: string): Promise<string> {
  const email = fixedEmail ?? `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e6)}@example.com`;
  const res = await registerApi(page.request, { name, email, password: 'password123' });
  expect(res.ok(), `register ${email}: ${res.status()} ${await res.text()}`).toBeTruthy();
  await page.goto('/');
  await expect(page.getByTestId('workspace-select')).toBeVisible();
  return email;
}

/** Opens the email form on /login when a sign-in provider is enabled (it sits behind "Sign in with email"); a no-op otherwise. */
export async function openEmailForm(page: Page) {
  const withEmail = page.getByTestId('login-with-email');
  await page.getByTestId('login-email').or(withEmail).first().waitFor();
  if (await withEmail.isVisible()) await withEmail.click();
}

export async function loginUi(page: Page, email: string, password = 'password123') {
  await page.goto('/login');
  await openEmailForm(page);
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill(password);
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('workspace-select')).toBeVisible();
}

export async function loginAdminUi(page: Page) {
  await loginUi(page, 'admin', 'admin123456');
}

/** The row for a tree node (collection, folder or request) by its visible name. */
export function treeNode(page: Page, name: string) {
  return page.locator('[data-testid="node-container"]', { has: page.getByTestId(`node-${name}`) }).first();
}

/** Opens a collection or folder in the tree unless it already is (the tree remembers what was open across reloads). */
export async function expandNode(page: Page, name: string) {
  const node = treeNode(page, name);
  await expect(node).toHaveAttribute('data-open', /^(true|false)$/);
  if ((await node.getAttribute('data-open')) !== 'true') await node.click();
  await expect(node).toHaveAttribute('data-open', 'true');
}

export async function openNodeMenu(page: Page, name: string) {
  const node = treeNode(page, name);
  await node.hover();
  await node.getByTestId('action-menu-btn').click();
}

export async function createCollectionUi(page: Page, name: string) {
  const empty = page.getByTestId('new-collection-empty-btn');
  if (await empty.isVisible().catch(() => false)) await empty.click();
  else await page.getByTestId('new-collection-btn').click();
  await page.getByTestId('prompt-input').fill(name);
  await page.getByTestId('prompt-input').press('Enter');
  await expect(page.getByTestId(`node-${name}`)).toBeVisible();
}

/** Opens the inline "new request" row of a collection/folder through the "+" on its row (it also expands the node). */
export async function startNewRequest(page: Page, parent: string | Locator) {
  const node = typeof parent === 'string' ? treeNode(page, parent) : parent;
  await node.hover();
  await node.getByTestId('add-request-btn').click();
}

export async function addViaMenu(page: Page, parent: string, kind: 'new-request' | 'new-folder', name: string) {
  if (kind === 'new-request') await startNewRequest(page, parent);
  else {
    await openNodeMenu(page, parent);
    await page.getByTestId(`action-menu-${kind}`).click();
  }
  await page.getByTestId('prompt-input').fill(name);
  await page.getByTestId('prompt-input').press('Enter');
  await expect(page.getByTestId(`node-${name}`)).toBeVisible();
}

/** A toast of the given type containing `text` (several toasts can be on screen at once). */
export async function expectToast(page: Page, type: 'success' | 'error' | 'info', text: string | RegExp) {
  await expect(page.getByTestId(`toast-${type}`).filter({ hasText: text }).first()).toBeVisible();
}

/** An API context logged in as the given account (its own rate-limit bucket). */
export async function apiAs(email: string, password = 'password123'): Promise<APIRequestContext> {
  const ctx = await playwrightRequest.newContext({
    baseURL: API_URL,
    extraHTTPHeaders: { 'X-Forwarded-For': `10.250.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` },
  });
  const res = await ctx.post('/api/auth/login', { data: { email, password } });
  expect(res.ok(), `login ${email}`).toBeTruthy();
  return ctx;
}

export async function apiAsAdmin(): Promise<APIRequestContext> {
  return apiAs('admin', 'admin123456');
}

/** Switches the sidebar workspace picker: by id, by exact name, or by position in the list. */
export async function selectWorkspace(page: Page, target: string | { label: string } | { index: number }) {
  await page.getByTestId('workspace-select').click();
  const list = page.getByRole('listbox', { name: 'Workspaces' });
  const opt = typeof target === 'string' ? list.getByTestId(`workspace-option-${target}`)
    : 'label' in target ? list.getByRole('option', { name: target.label, exact: true })
    : list.getByRole('option').nth(target.index);
  await opt.click();
}

/** Id of the workspace currently shown in the sidebar picker. */
export async function activeWorkspaceId(page: Page): Promise<string> {
  return (await page.getByTestId('workspace-select').getAttribute('data-value')) ?? '';
}

/** Waits until a workspace named `name` is in the sidebar picker's list (active or not). */
export async function expectWorkspaceListed(page: Page, name: string, timeout = 10000) {
  const trigger = page.getByTestId('workspace-select');
  await expect(async () => {
    if ((await trigger.innerText()).includes(name)) return;
    await trigger.click();
    try { await expect(page.getByRole('option', { name, exact: true }).first()).toBeVisible({ timeout: 1000 }); }
    finally { await page.keyboard.press('Escape'); }
  }).toPass({ timeout });
}

/**
 * Chooses an option of a shared <Listbox> (env picker, role pickers): `trigger` is the button's test id (or a
 * locator for it, e.g. inside one member row), `target` the exact option label or `{ value }`.
 */
export async function pickOption(page: Page, trigger: string | Locator, target: string | { value: string }) {
  const btn = typeof trigger === 'string' ? page.getByTestId(trigger) : trigger;
  await btn.click();
  const id = await btn.getAttribute('data-testid');
  const list = page.getByTestId(`${id}-list`);
  const opt = typeof target === 'string'
    ? list.getByRole('option').filter({ has: page.getByText(target, { exact: true }) })
    : list.getByTestId(`${id}-option-${target.value || 'none'}`);
  await opt.click();
}

/** Opens the workspace switcher and chooses "New workspace…" (it shows the inline name row). */
export async function openNewWorkspace(page: Page) {
  await page.getByTestId('workspace-select').click();
  await page.getByTestId('workspace-new-btn').click();
}

/** Accepts every email invite waiting for this signed-in user: an invite makes them a member only then (security plan L13). */
export async function acceptInvites(api: import('@playwright/test').APIRequestContext) {
  const res = await api.get('/api/invites');
  expect(res.ok(), `my invites: ${res.status()}`).toBeTruthy();
  for (const invite of await res.json()) {
    expect((await api.post(`/api/invites/${invite.id}/accept`)).status(), 'accept invite').toBe(200);
  }
}
