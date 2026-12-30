import { test, expect } from '../fixtures';
import { startNewRequest, registerUser, pickOption, apiAs, selectWorkspace, activeWorkspaceId, createCollectionUi, addViaMenu, treeNode, openNodeMenu, expandNode, openEmailForm, acceptInvites } from '../helpers';
import { type Page } from '@playwright/test';
import { mockServer, scene, envVar, fileVar } from '../scene';

/**
 * Variable scopes below the environment level had no e2e coverage:
 *  - collection variables (GroupEditModal's Variables tab)
 *  - cross-workspace profile variables (PUT /user-profile-variables)
 *
 * environments.spec.ts already covers globals-vs-environment precedence, so
 * this file starts where that one stops and pins the rest of the chain:
 * globals < collection < environment < profile.
 */
test.describe('Variable Scopes', () => {
  test.describe.configure({ mode: 'serial' });

  const ts = Date.now();
  const EMAIL = `varscope_${ts}@example.com`;
  const COLLECTION = `Scope Collection ${ts}`;

  async function login(page: import('@playwright/test').Page) {
    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill(EMAIL);
    await page.getByTestId('login-password').fill('password123');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
  }

  test('register, and give a collection its own variables', async ({ page }) => {
    await registerUser(page, 'varscope', 'Scope User', EMAIL);

    await page.getByTestId('new-collection-empty-btn').click();
    await page.getByTestId('prompt-input').fill(COLLECTION);
    await page.getByTestId('prompt-input').press('Enter');
    const colNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId(`node-${COLLECTION}`) });
    await expect(colNode).toBeVisible();

    await colNode.hover();
    await colNode.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-edit-settings').click();

    // Collections open on the Variables tab; folders have no such tab.
    await page.getByTestId('group-edit-variables-tab').click();
    await page.getByTestId('group-add-var-btn').click();
    await page.getByTestId('group-var-key-0').fill('host');
    await page.getByTestId('group-var-val-0').fill('collection-host.example.com');
    await page.getByTestId('group-add-var-btn').click();
    await page.getByTestId('group-var-key-1').fill('shadowed');
    await page.getByTestId('group-var-val-1').fill('from-collection');
    await page.getByTestId('group-edit-save-btn').click();

    // Reopening has to show what was saved, not an empty table.
    await colNode.hover();
    await colNode.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-edit-settings').click();
    await page.getByTestId('group-edit-variables-tab').click();
    await expect(page.getByTestId('group-var-key-0')).toHaveValue('host');
    await expect(page.getByTestId('group-var-val-0')).toHaveValue('collection-host.example.com');
    await page.keyboard.press('Escape');
  });

  test('a collection variable resolves in a request saved under it', async ({ page }) => {
    await login(page);
    await page.route('https://collection-host.example.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' })
    );

    const colNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId(`node-${COLLECTION}`) });
    await colNode.hover();
    await startNewRequest(page, colNode);
    await page.getByTestId('prompt-input').fill('Scoped Request');
    await page.getByTestId('prompt-input').press('Enter');
    await page.getByTestId('node-Scoped Request').click();

    // {{host}} only resolves because the request belongs to the collection
    // that declares it — the collection id is what scopes the lookup.
    await page.getByTestId('request-url-input').fill('https://{{host}}/ping');
    const sent = page.waitForRequest((r) => r.url().includes('collection-host.example.com'));
    await page.getByTestId('request-send-btn').click();
    expect((await sent).url()).toBe('https://collection-host.example.com/ping');
    await expect(page.getByTestId('response-status')).toContainText('200');
  });

  test('profile variables save, reload and resolve in a request', async ({ page }) => {
    await login(page);
    await page.route('https://profile-host.example.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    );

    await page.getByTestId('tab-environments').click();
    await page.getByTestId('env-profile-variables-btn').click();
    const editor = page.getByTestId('profile-variables-editor');
    await expect(editor).toContainText('all workspaces');

    await editor.getByRole('button', { name: 'Add Variable' }).click();
    await editor.getByPlaceholder('New variable').last().fill('profilehost');
    await editor.getByPlaceholder('Value').last().fill('profile-host.example.com');
    const saved = page.waitForResponse((r) => r.url().includes('/user-profile-variables') && r.request().method() === 'PUT');
    await editor.getByRole('button', { name: 'Save' }).click();
    await saved;

    await page.reload();
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('env-profile-variables-btn').click();
    await expect(editor.getByPlaceholder('New variable').first()).toHaveValue('profilehost');

    await page.getByTestId('tab-collections').click();
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://{{profilehost}}/ping');
    const sent = page.waitForRequest((r) => r.url().includes('profile-host.example.com'));
    await page.getByTestId('request-send-btn').click();
    expect((await sent).url()).toBe('https://profile-host.example.com/ping');
  });

  test('a profile variable wins over the collection variable of the same name', async ({ page }) => {
    await login(page);
    await page.route('https://precedence.example.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    );

    // "shadowed" is already set to from-collection by the first test.
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('env-profile-variables-btn').click();
    const editor = page.getByTestId('profile-variables-editor');
    await editor.getByRole('button', { name: 'Add Variable' }).click();
    await editor.getByPlaceholder('New variable').last().fill('shadowed');
    await editor.getByPlaceholder('Value').last().fill('from-profile');
    await editor.getByRole('button', { name: 'Save' }).click();

    await page.getByTestId('tab-collections').click();
    await page.getByTestId(`node-${COLLECTION}`).click();
    await page.getByTestId('node-Scoped Request').click();
    await page.getByTestId('request-url-input').fill('https://precedence.example.com/?v={{shadowed}}');

    const sent = page.waitForRequest((r) => r.url().includes('precedence.example.com'));
    await page.getByTestId('request-send-btn').click();
    expect((await sent).url()).toContain('v=from-profile');
  });
});

/**
 * The element is on screen for real: inside the viewport (8px margin) and not painted over or clipped
 * (the topmost element at its centre is inside it).
 */
async function expectOnTopInView(loc: import('@playwright/test').Locator) {
  await expect(loc).toBeVisible();
  const r = await loc.evaluate((el: HTMLElement) => {
    const b = el.getBoundingClientRect();
    const pe = el.style.pointerEvents;
    el.style.pointerEvents = 'auto'; // a tooltip ignores the pointer; let elementFromPoint see it
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    el.style.pointerEvents = pe;
    return { onTop: !!hit && el.contains(hit), inside: b.left >= 0 && b.top >= 0 && b.right <= innerWidth - 8 && b.bottom <= innerHeight };
  });
  expect(r, 'visible on top and inside the viewport').toEqual({ onTop: true, inside: true });
}

test.describe("variable-popovers", () => {
test.describe('variable hover tooltip', () => {
  test.use({ viewport: { width: 1800, height: 900 } });

  test('hovering a {{variable}} in the URL shows its value and source', async ({ page }) => {
    const email = await registerUser(page, 'varhover');
    const wsId = await activeWorkspaceId(page);
    const api = await apiAs(email);
    const mkVar = (key: string, value: string, extra = {}) => ({ key, initialValue: value, currentValue: value, isSecret: false, enabled: true, ...extra });
    expect((await api.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Hover Env', variables: [mkVar('host', 'env-host.test'), mkVar('ak', 'sekret', { isSecret: true }), mkVar('pl', 'only-env')] } })).ok()).toBeTruthy();
    expect((await api.put('/api/user-profile-variables', { data: { variables: [{ key: 'host', value: 'profile-host.test', enabled: true, type: 'default' }] } })).ok()).toBeTruthy();
    const col = await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Hover Col' } })).json();
    const made = await api.post(`/api/collections/${col.id ?? col._id}/requests`, { data: { name: 'Hover Req', method: 'GET', url: 'https://{{host}}/{{pl}}/{{ak}}/{{$timestamp}}/{{no}}' } });
    expect(made.ok()).toBeTruthy();

    await page.reload();
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('env-node-Hover Env').click();
    await pickOption(page, 'env-select', 'Hover Env');
    await page.getByTestId('tab-collections').click();
    await page.getByTestId('node-Hover Col').click();
    await page.getByTestId('node-Hover Req').click();
    await expect(page.getByTestId('request-url-input')).toHaveValue(/\{\{host\}\}/);

    // The extension banner slides in late and shifts the layout; wait for it so positions are stable.
    await page.getByText('The browser blocked a request.').waitFor({ timeout: 5000 }).catch(() => {});
    const tip = page.getByTestId('variable-hover');
    const hover = async (name: string) => {
      const box = (await page.locator(`[data-var="${name}"]`).first().boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    };

    await hover('pl');
    await expect(tip).toContainText('pl');
    await expect(page.getByTestId('variable-hover-value')).toHaveText('only-env');
    await expect(page.getByTestId('variable-hover-source')).toHaveText(/Environment Hover Env/);

    // The profile value wins over the environment one, and the tooltip says so.
    await hover('host');
    await expect(page.getByTestId('variable-hover-value')).toHaveText('profile-host.test');
    await expect(page.getByTestId('variable-hover-source')).toContainText('Source: Personal');
    await expect(page.getByTestId('variable-hover-source')).toContainText('overrides Environment Hover Env');

    await hover('ak');
    await expect(page.getByTestId('variable-hover-value')).toHaveText('••••');

    // [UX-H1] With the caret inside a secret's braces the value stays masked too.
    await page.mouse.move(5, 5);
    const urlField = page.getByTestId('request-url-input');
    await urlField.click();
    await urlField.evaluate((el: HTMLInputElement) => { const at = el.value.indexOf('{{ak}}') + 2; el.setSelectionRange(at, at); });
    await page.keyboard.press('ArrowRight');
    const atCaret = page.getByText('Value of ak').locator('..');
    await expect(atCaret).toContainText('••••');
    await expect(atCaret).not.toContainText('sekret');
    await urlField.blur();

    await hover('$timestamp');
    await expect(page.getByTestId('variable-hover-source')).toHaveText('Dynamic value');
    await hover('no');
    await expect(page.getByTestId('variable-hover-source')).toHaveText('Not defined in any scope');

    await page.mouse.move(5, 5);
    await expect(tip).toHaveCount(0);
  });

  /** Hovers the first `{{name}}` token inside `scope` (the page by default). */
  const hoverToken = async (page: Page, name: string, scope = page.locator('body')) => {
    await page.mouse.move(5, 5);
    const box = (await scope.locator(`[data-var="${name}"]`).first().boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  };
  const expectTooltipOnTop = (page: Page) => expectOnTopInView(page.getByTestId('variable-hover'));

  test('[NESTED-VARS] hovering a variable whose value holds variables shows the fully resolved value', async ({ page }) => {
    await mockServer(page);
    await scene(page, { url: '{{Urlpop}}/x', headers: [{ key: 'X-U', value: '{{Urlpop}}', enabled: true }] },
      [envVar('Urlpop', 'https://{{gateway}}/endpoint'), envVar('gateway', '{{gwhost}}'), envVar('gwhost', 'gw.test')]);
    await page.getByText('The browser blocked a request.').waitFor({ timeout: 5000 }).catch(() => {});
    await hoverToken(page, 'Urlpop', page.getByTestId('request-url-input').locator('..'));
    await expect(page.getByTestId('variable-hover-value')).toHaveText('https://{{gateway}}/endpoint');
    await expect(page.getByTestId('variable-hover-resolved')).toHaveText('https://gw.test/endpoint');
    await expectTooltipOnTop(page);

    // The same tooltip in the Headers table is not cut off by the pane.
    await page.getByTestId('req-tab-headers').click();
    const headerValue = page.locator('[data-var="Urlpop"]').nth(1);
    await expect(headerValue).toBeVisible();
    await hoverToken(page, 'Urlpop', headerValue.locator('xpath=../..'));
    await expect(page.getByTestId('variable-hover-resolved')).toHaveText('https://gw.test/endpoint');
    await expectTooltipOnTop(page);
  });

  test('[VAR-POPOVER-CLIP] at a 375px window the tooltip and the popover keep inside the screen', async ({ page }) => {
    await mockServer(page);
    await scene(page, { url: '{{longv}}' }, [envVar('longv', 'https://a-very-long-host-name.example.test/' + 'segment/'.repeat(20))]);
    await page.setViewportSize({ width: 375, height: 800 });
    await page.getByText('The browser blocked a request.').waitFor({ timeout: 5000 }).catch(() => {});
    await hoverToken(page, 'longv');
    await expect(page.getByTestId('variable-hover-value')).toContainText('a-very-long-host-name');
    await expectTooltipOnTop(page);
    await page.mouse.move(5, 5);
    const box = (await page.locator('[data-var="longv"]').first().boundingBox())!;
    await page.mouse.click(box.x + 10, box.y + box.height / 2, { button: 'right' });
    await expectOnTopInView(page.getByTestId('variable-popover'));
  });

  test('[NESTED-VARS-UX] hover warns about a cycle and an undefined nested name; Send warns about the cycle in a toast', async ({ page }) => {
    await mockServer(page);
    await scene(page, { url: 'https://mock.test/{{ca}}/{{nm}}/{{plain}}' },
      [envVar('ca', '{{cb}}'), envVar('cb', '{{ca}}'), envVar('nm', 'https://{{gateway}}/endpoint'), envVar('plain', 'abc')]);
    await page.getByText('The browser blocked a request.').waitFor({ timeout: 5000 }).catch(() => {});

    await hoverToken(page, 'ca');
    await expect(page.getByTestId('variable-hover-warning')).toHaveText(/cycle: ca → cb → ca, left unresolved/i);
    await expect(page.getByTestId('variable-hover-resolved')).toHaveCount(0);

    await hoverToken(page, 'nm');
    await expect(page.getByTestId('variable-hover-warning')).toHaveText('gateway is not defined in any scope');
    // Nothing resolved, so no "Resolves to" line repeating the raw value.
    await expect(page.getByTestId('variable-hover-resolved')).toHaveCount(0);

    // A value without variables shows no "Resolves to" line that would only repeat it.
    await hoverToken(page, 'plain');
    await expect(page.getByTestId('variable-hover-value')).toHaveText('abc');
    await expect(page.getByTestId('variable-hover-resolved')).toHaveCount(0);

    await page.mouse.move(5, 5);
    await page.getByTestId('request-send-btn').click();
    await page.getByRole('button', { name: 'Send without it' }).click();
    await expect(page.getByTestId('toast-warning').filter({ hasText: 'ca → cb → ca' })).toBeVisible();
  });

  test('[VAR-PRECEDENCE] an environment variable wins over the collection one, in the tooltip, at the caret and on Send', async ({ page }) => {
    const seen = await mockServer(page);
    const { colId } = await scene(page, { url: 'https://mock.test/{{colv}}/{{only}}' }, [envVar('colv', 'from-env')]);
    expect((await page.request.put(`/api/collections/${colId}`, { data: { variables: [{ key: 'colv', value: 'from-col', enabled: true }, { key: 'only', value: 'col-only', enabled: true }] } })).ok()).toBeTruthy();
    await page.reload();
    await expandNode(page, 'Col');
    await page.getByTestId('node-Req').click();
    await pickOption(page, 'env-select', 'EnvA');
    await page.getByText('The browser blocked a request.').waitFor({ timeout: 5000 }).catch(() => {});
    await hoverToken(page, 'colv');
    await expect(page.getByTestId('variable-hover-value')).toHaveText('from-env');
    await expect(page.getByTestId('variable-hover-source')).toContainText('Source: Environment EnvA');
    await expect(page.getByTestId('variable-hover-source')).toContainText('overrides Collection');
    await hoverToken(page, 'only');
    await expect(page.getByTestId('variable-hover-value')).toHaveText('col-only');
    await expect(page.getByTestId('variable-hover-source')).toContainText('Source: Collection');
    // The caret inside the token shows the same winner.
    await page.mouse.move(5, 5);
    const url = page.getByTestId('request-url-input');
    await url.click();
    await url.evaluate((el: HTMLInputElement) => { const at = el.value.indexOf('colv') + 1; el.setSelectionRange(at, at); });
    await page.keyboard.press('ArrowRight');
    await expect(page.getByText('Value of colv').locator('..')).toContainText('from-env');
    await page.getByTestId('request-send-btn').click();
    await expect.poll(() => seen[0]?.url).toContain('mock.test/from-env/col-only');
  });
});


/**
 * Right-clicking a {{variable}} shows which scope its value comes from and lets the user edit it there.
 * Precedence: profile > environment > global, so a name defined in several scopes shows the winner
 * and lists the shadowed values.
 */
test('right-click on a variable shows its source scope and edits it in that scope', async ({ page }) => {
  await registerUser(page, 'varctx');
  const wsId = (await (await page.request.get('/api/workspaces')).json()).find((w: any) => w.isPersonal)._id;
  const v = (key: string, value: string) => ({ key, initialValue: value, currentValue: value, enabled: true, type: 'default' });

  const env = await (await page.request.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Staging', variables: [v('host', 'env-host'), v('both', 'env-both')] } })).json();
  await page.request.put(`/api/workspaces/${wsId}/global-environment`, { data: { variables: [v('both', 'global-both')] } });
  await page.reload();
  await expect(page.getByTestId('workspace-select')).toBeVisible();
  await pickOption(page, 'env-select', { value: env._id });

  await page.getByTestId('create-request-btn').click();
  const url = page.getByTestId('request-url-input');
  await url.fill('{{host}}');
  await url.click({ button: 'right', position: { x: 20, y: 10 } });

  const pop = page.getByTestId('variable-popover');
  await expect(pop).toBeVisible();
  await expect(page.getByTestId('variable-popover-source')).toContainText('Environment');
  // [VAR-POPOVER-CLIP] the whole popover is on top, not clipped by the URL bar: source, value and buttons show.
  await expectOnTopInView(pop);
  await expectOnTopInView(page.getByTestId('variable-popover-source'));
  await expectOnTopInView(page.getByTestId('variable-popover-save'));
  // [VAR-POPOVER-FOCUS] the popover's value field has focus: typing edits it, not the URL, and Escape closes it.
  const popInput = page.getByTestId('variable-popover-input');
  await expect(popInput).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type('Q');
  await expect(popInput).toHaveValue('env-hostQ');
  await expect(url).toHaveValue('{{host}}');
  // [VAR-POPOVER-KEYS] Tab stays inside the dialog: input → Close → Save → input.
  const closeBtn = pop.getByRole('button', { name: 'Close' });
  await page.keyboard.press('Tab');
  await expect(closeBtn).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('variable-popover-save')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(popInput).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('variable-popover-save')).toBeFocused();
  // Escape, Close and Save give focus back to the field that opened the popover.
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
  await expect(url).toBeFocused();
  await url.click({ button: 'right', position: { x: 20, y: 10 } });
  await expect(popInput).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter'); // Close
  await expect(pop).toHaveCount(0);
  await expect(url).toBeFocused();
  await url.click({ button: 'right', position: { x: 20, y: 10 } });
  await expect(popInput).toBeFocused();
  await page.getByTestId('variable-popover-input').fill('edited-host');
  await page.getByTestId('variable-popover-save').click();
  await expect(pop).toHaveCount(0); // closes once the save has answered
  await expect(url).toBeFocused();

  const saved = await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json();
  const staging = saved.find((e: any) => e._id === env._id);
  expect(staging.variables.find((x: any) => x.key === 'host').currentValue).toBe('edited-host');

  // a name defined in two scopes: the environment wins and the global value is listed as shadowed
  await url.fill('{{both}}');
  await url.click({ button: 'right', position: { x: 20, y: 10 } });
  await expect(page.getByTestId('variable-popover-source')).toContainText('Environment');
  await expect(page.getByTestId('variable-popover-shadowed')).toContainText('Global');
  await expect(page.getByTestId('variable-popover-shadowed')).toContainText('global-both');
});

test.describe('[BODY-VARS] variables in the body editor', () => {
  const RAW = '{\n"a": "{{host}}",\n"b": {{nope}},\n"c": "{{key}}",\n"d": "{{$guid}}",\n"e": "{{doc}}"\n}';
  const token = (page: Page, name: string) => page.locator('.view-line', { hasText: `{{${name}}}` });
  /** The middle of `{{name}}` on screen (its box is read from the text itself). */
  const spot = async (page: Page, name: string) => {
    await expect(token(page, name)).toBeVisible();
    return token(page, name).evaluate((line, text) => {
      const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = []; while (walk.nextNode()) nodes.push(walk.currentNode as Text);
      let at = nodes.map((n) => n.data).join('').indexOf(text) + Math.floor(text.length / 2);
      for (const n of nodes) {
        if (at < n.data.length) { const r = document.createRange(); r.setStart(n, at); r.setEnd(n, at + 1); const b = r.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }
        at -= n.data.length;
      }
      throw new Error(`${text} is not in the line`);
    }, `{{${name}}}`);
  };
  const hover = async (page: Page, name: string) => { await page.mouse.move(5, 5); const p = await spot(page, name); await page.mouse.move(p.x, p.y); };
  const menu = async (page: Page, name: string) => {
    const p = await spot(page, name);
    await page.mouse.click(p.x, p.y, { button: 'right' });
    const labels = page.locator('.monaco-menu .action-label');
    await expect(labels.first()).toBeVisible();
    return labels;
  };
  const pick = async (page: Page, label: string) => {
    const item = page.locator('.monaco-menu .action-label', { hasText: label });
    await item.hover();
    await page.waitForTimeout(300); // Monaco's menu ignores a click that comes right after it opens
    await item.click();
  };
  const open = async (page: Page) => {
    const { wsId } = await scene(page, { method: 'POST', body: { mode: 'raw', rawLanguage: 'json', raw: RAW } },
      [{ ...envVar('host', 'current-host'), initialValue: 'initial-host' }, { ...envVar('key', 'sekret'), isSecret: true }]);
    await fileVar(page, wsId, 'doc', Buffer.from('0123456789'), { name: 'doc.pdf', contentType: 'application/pdf' });
    await page.reload();
    await expandNode(page, 'Col');
    await page.getByTestId('node-Req').click();
    await pickOption(page, 'env-select', 'EnvA');
    await page.getByTestId('req-tab-body').click();
    await expect(page.locator('.var-token', { hasText: 'host' })).toBeVisible();
    await page.getByText('The browser blocked a request.').waitFor({ timeout: 5000 }).catch(() => {});
    return wsId;
  };

  test('are highlighted, show their value on hover, and recolour with the environment', async ({ page }) => {
    await open(page);
    await expect(page.locator('.var-token', { hasText: '$guid' })).toBeVisible();
    await expect(page.locator('.var-token', { hasText: 'doc' })).toBeVisible();
    await expect(page.locator('.var-token-undefined', { hasText: 'nope' })).toBeVisible();

    await hover(page, 'host');
    await expect(page.getByTestId('variable-hover-value')).toHaveText('current-host');
    await expect(page.getByTestId('variable-hover-source')).toContainText('Source: Environment EnvA');
    await expectOnTopInView(page.getByTestId('variable-hover'));
    await hover(page, 'key');
    await expect(page.getByTestId('variable-hover-value')).toHaveText('••••');
    await hover(page, 'doc');
    await expect(page.getByTestId('variable-hover-value')).toHaveText('doc.pdf · 10 B · 16 B as base64');
    await hover(page, '$guid');
    await expect(page.getByTestId('variable-hover-source')).toHaveText('Dynamic value');
    await hover(page, 'nope');
    await expect(page.getByTestId('variable-hover-source')).toHaveText('Not defined in any scope');
    await page.mouse.move(5, 5);
    await expect(page.getByTestId('variable-hover')).toHaveCount(0);

    await pickOption(page, 'env-select', { value: '' });
    await expect(page.locator('.var-token-undefined', { hasText: 'host' })).toBeVisible();
  });

  test('Edit value… saves the Current value only and leaves the body as it was; Set value… creates a variable', async ({ page }) => {
    const wsId = await open(page);
    const vars = async () => (await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json())[0].variables;
    const labels = await menu(page, 'host');
    await expect(labels.first()).toHaveText('Edit value…');
    await pick(page, 'Edit value…');
    const input = page.getByTestId('variable-popover-input');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('current-host');
    await expectOnTopInView(page.getByTestId('variable-popover'));
    await input.fill('edited-host');
    await input.press('Enter');
    await expect(page.getByTestId('variable-popover')).toHaveCount(0);
    expect((await vars()).find((v: any) => v.key === 'host')).toMatchObject({ initialValue: 'initial-host', currentValue: 'edited-host' });
    await expect(token(page, 'host')).toBeVisible();
    await hover(page, 'host');
    await expect(page.getByTestId('variable-hover-value')).toHaveText('edited-host');

    await expect((await menu(page, 'nope')).first()).toHaveText('Set value…');
    await pick(page, 'Set value…');
    await expect(page.getByTestId('variable-popover-source')).toHaveText('Not defined in any scope');
    await input.fill('7');
    await page.getByTestId('variable-popover-save').click();
    await expect(page.locator('.var-token', { hasText: 'nope' })).toBeVisible();
    expect((await vars()).find((v: any) => v.key === 'nope').currentValue).toBe('7');
  });

  test('no value entry on a dynamic or file variable, or on plain text', async ({ page }) => {
    await open(page);
    for (const name of ['$guid', 'doc']) {
      const labels = await menu(page, name);
      await expect(labels.filter({ hasText: /Edit value|Set value/ })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(labels).toHaveCount(0);
    }
    const line = (await page.locator('.view-line').last().boundingBox())!;
    await page.mouse.click(line.x + 200, line.y + line.height / 2, { button: 'right' });
    await expect(page.locator('.monaco-menu .action-label').first()).toBeVisible();
    await expect(page.locator('.monaco-menu .action-label', { hasText: /Edit value|Set value/ })).toHaveCount(0);
  });
});

/** WATCH: chosen variables stay in view on the right, whichever request is open (docs/plans/variable-watch-spec.md). */
test.describe('[WATCH] Watch panel', () => {
  const row = (page: Page, id: string) => page.locator(`[data-testid="watch-row"][data-watch="${id}"]`);
  const pick = (page: Page, id: string) => page.locator(`[data-testid="watch-pick"][data-watch="${id}"] input`);
  const value = (page: Page, id: string) => row(page, id).getByTestId('watch-value');
  const open = async (page: Page) => {
    const s = await scene(page, {}, [{ ...envVar('host', 'current-host'), initialValue: 'initial-host' }, { ...envVar('key', 'sekret'), isSecret: true }]);
    expect((await page.request.put(`/api/collections/${s.colId}`, { data: { variables: [{ key: 'version', value: 'v2', enabled: true }] } })).ok()).toBeTruthy();
    expect((await page.request.put(`/api/workspaces/${s.wsId}/global-environment`, { data: { variables: [envVar('token', 'global-token')] } })).ok()).toBeTruthy();
    expect((await page.request.put('/api/user-profile-variables', { data: { variables: [{ key: 'token', value: 'my-token', enabled: true }] } })).ok()).toBeTruthy();
    expect((await page.request.post(`/api/workspaces/${s.wsId}/environments`, { data: { name: 'EnvB', variables: [envVar('other', '1')] } })).ok()).toBeTruthy();
    await page.reload();
    await expect(page.getByTestId('request-url-input')).toBeVisible();
    await page.getByTestId('watch-toggle').click();
    await expect(page.getByTestId('watch-empty')).toBeVisible();
    return { ...s, version: `collection-${s.colId}-version` };
  };
  const add = async (page: Page, ids: string[]) => {
    await page.getByTestId('watch-add').click();
    for (const id of ids) await pick(page, id).check();
    await page.getByTestId('watch-pick-add').click();
    await expect(page.getByTestId('watch-picker')).toHaveCount(0);
  };
  const type = async (page: Page, id: string, text: string) => {
    await value(page, id).click();
    await page.getByTestId('watch-input').fill(text);
    await page.getByTestId('watch-input').press('Enter');
    await expect(page.getByTestId('watch-input')).toHaveCount(0);
  };

  test('watches a variable of every source beside the request, and stays after a reload', async ({ page }) => {
    const { version } = await open(page);
    const ids = ['profile-token', 'environment-host', version, 'global-token'];
    await add(page, ids);
    await expect(value(page, 'profile-token')).toHaveText('my-token');
    await expect(value(page, 'environment-host')).toHaveText('current-host');
    await expect(value(page, version)).toHaveText('v2');
    await expect(value(page, 'global-token')).toHaveText('global-token');
    await expect(row(page, 'global-token').getByTestId('watch-overridden')).toHaveText('Overridden by Personal');

    const panel = (await page.getByTestId('watch-panel').boundingBox())!, work = (await page.getByTestId('work-area').boundingBox())!;
    expect(work.x + work.width).toBeLessThanOrEqual(panel.x + 1); // beside it, not over it

    await page.reload();
    await expect(page.getByTestId('watch-row')).toHaveCount(4);
    await expect(value(page, version)).toHaveText('v2');
    await page.getByTestId('watch-close').click();
    await expect(page.getByTestId('watch-panel')).toHaveCount(0);
    await expect(page.getByTestId('watch-toggle')).toBeFocused();
  });

  test('editing saves in the source of the row; Escape cancels; an emptied value falls back to the Initial value', async ({ page }) => {
    const { wsId, colId, version } = await open(page);
    await add(page, ['profile-token', 'environment-host', version, 'global-token']);
    await type(page, 'profile-token', 'my-new');
    await type(page, 'environment-host', 'new-host');
    await type(page, version, 'v3');
    await type(page, 'global-token', 'new-global');
    const get = async (url: string) => (await page.request.get(url)).json();
    expect((await get('/api/user-profile-variables')).variables[0].value).toBe('my-new');
    expect((await get(`/api/workspaces/${wsId}/environments`)).find((e: any) => e.name === 'EnvA').variables[0]).toMatchObject({ initialValue: 'initial-host', currentValue: 'new-host' });
    expect((await get(`/api/workspaces/${wsId}/global-environment`)).variables[0].currentValue).toBe('new-global');
    await page.reload(); // the collection as the server has it
    await expect(value(page, version)).toHaveText('v3');
    expect(colId).toBeTruthy();

    await value(page, 'environment-host').click();
    await page.getByTestId('watch-input').fill('nope');
    await page.getByTestId('watch-input').press('Escape');
    await expect(value(page, 'environment-host')).toHaveText('new-host');

    await type(page, 'environment-host', '');
    await expect(value(page, 'environment-host')).toHaveText('initial-host');
    await expect(row(page, 'environment-host').getByTestId('watch-initial')).toHaveText('Using the Initial value');
  });

  test('leaving a field by clicking another row saves it and opens that row', async ({ page }) => {
    await open(page);
    await add(page, ['profile-token', 'global-token']);
    await value(page, 'profile-token').click();
    await page.getByTestId('watch-input').fill('left');
    await value(page, 'global-token').click();
    await expect(value(page, 'profile-token')).toHaveText('left');
    await expect(row(page, 'global-token').getByTestId('watch-input')).toBeFocused();
  });

  test('a refused save keeps the typed text and says why', async ({ page }) => {
    await open(page);
    await add(page, ['profile-token']);
    await page.route('**/api/user-profile-variables', (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 422, json: { message: 'Refused for the test.' } }) : route.fallback()));
    await value(page, 'profile-token').click();
    await page.getByTestId('watch-input').fill('typed');
    await page.getByTestId('watch-input').press('Enter');
    await expect(page.getByTestId('watch-error')).toContainText('Refused for the test.');
    await expect(page.getByTestId('watch-input')).toHaveValue('typed');
  });

  test('an environment row follows the picker; a missing variable is set from its row', async ({ page }) => {
    await open(page);
    await add(page, ['environment-host']);
    await pickOption(page, 'env-select', 'EnvB');
    await expect(row(page, 'environment-host').getByTestId('watch-missing')).toContainText('Not defined in EnvB');
    await row(page, 'environment-host').getByTestId('watch-set').click();
    await page.getByTestId('watch-input').fill('b-host');
    await page.getByTestId('watch-input').press('Enter');
    await expect(value(page, 'environment-host')).toHaveText('b-host');
    await pickOption(page, 'env-select', 'EnvA');
    await expect(value(page, 'environment-host')).toHaveText('current-host');
    await pickOption(page, 'env-select', { value: '' });
    await expect(page.getByTestId('watch-group-environment')).toContainText('No environment selected');
  });

  test('a new name is created in the chosen source; Stop watching never deletes a variable', async ({ page }) => {
    await open(page);
    await page.getByTestId('watch-add').click();
    await page.getByTestId('watch-search').fill('fresh');
    await page.getByTestId('watch-create-profile').click();
    await page.getByTestId('watch-input').fill('made here');
    await page.getByTestId('watch-input').press('Enter');
    await expect(value(page, 'profile-fresh')).toHaveText('made here');
    await row(page, 'profile-fresh').getByTestId('watch-stop').click();
    await expect(row(page, 'profile-fresh')).toHaveCount(0);
    const vars = (await (await page.request.get('/api/user-profile-variables')).json()).variables;
    expect(vars.find((v: any) => v.key === 'fresh').value).toBe('made here');
    await page.getByTestId('watch-undo').click();
    await expect(value(page, 'profile-fresh')).toHaveText('made here');
  });

  test('a secret is masked until it is revealed, and its edit starts empty', async ({ page }) => {
    await open(page);
    await add(page, ['environment-key']);
    await expect(value(page, 'environment-key')).toHaveText('••••');
    await row(page, 'environment-key').getByTestId('watch-reveal').click();
    await expect(value(page, 'environment-key')).toHaveText('sekret');
    await row(page, 'environment-key').getByTestId('watch-edit').click();
    await expect(page.getByTestId('watch-input')).toHaveValue('');
    await page.getByTestId('watch-input').press('Enter');
    await expect(value(page, 'environment-key')).toHaveText('sekret');
  });

  test('a viewer changes only Personal, and shared secrets stay masked', async ({ page }) => {
    const { version } = await open(page);
    await add(page, ['profile-token', 'environment-host', 'environment-key', version]);
    // The workspace and its collection as a viewer gets them.
    await page.route(/\/api\/workspaces(\?.*)?$/, async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: (await res.json()).map((w: any) => ({ ...w, myRole: 'viewer' })) });
    });
    await page.reload();
    await expect(page.getByTestId('watch-viewer')).toBeVisible();
    await expect(row(page, 'environment-host').getByTestId('watch-edit')).toHaveCount(0);
    await expect(value(page, 'environment-key')).toHaveText('••••');
    await expect(row(page, 'environment-key').getByTestId('watch-reveal')).toHaveCount(0);
    await expect(row(page, 'environment-key').getByTestId('watch-copy')).toHaveCount(0);
    await type(page, 'profile-token', 'viewer-token');
    await expect(value(page, 'profile-token')).toHaveText('viewer-token');
  });

  test('on a narrow screen it opens over the page and Escape closes it', async ({ page }) => {
    await open(page);
    await page.setViewportSize({ width: 900, height: 700 });
    await expect(page.getByTestId('watch-panel')).toHaveCount(0);
    await page.getByTestId('watch-toggle').click();
    await expect(page.getByTestId('watch-close')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('watch-panel')).toHaveCount(0);

    // On a phone the button would squeeze the environment picker: it is an entry of the ⋯ menu.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('watch-toggle')).toBeHidden();
    await page.getByTestId('more-actions').click();
    await page.getByTestId('menu-watch').click();
    await expect(page.getByTestId('watch-close')).toBeFocused();
    await page.getByTestId('watch-close').click();
    await expect(page.getByTestId('more-actions')).toBeFocused();
  });
});

/** PASTE1: the right-click menu of a URL/header field offered only the variables ("Insert <name>"); Paste comes first and inserts the clipboard. */
test('[PASTE1] right-click menu in the URL field starts with Paste, which inserts the clipboard text', async ({ page }) => {
  await registerUser(page, 'ctxpaste');
  await page.getByTestId('create-request-btn').click();
  const url = page.getByTestId('request-url-input');
  await url.fill('https://a.test/');
  await page.evaluate(() => navigator.clipboard.writeText('pasted-part'));
  await url.click({ button: 'right', position: { x: 20, y: 10 } });
  const items = page.getByTestId('context-menu-item');
  await expect(items.first()).toHaveText('Paste');
  await items.first().click();
  await expect(url).toHaveValue(/pasted-part/);

  // The rest of the standard edit actions follow, then the variables.
  await url.click({ button: 'right', position: { x: 20, y: 10 } });
  await expect(items.nth(1)).toHaveText('Cut');
  await expect(items.nth(2)).toHaveText('Copy');
  await expect(items.nth(3)).toHaveText('Select all');
  await expect(items.nth(4)).toHaveText('Clear');
  await items.nth(2).click(); // Copy with no selection copies the whole URL
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await url.inputValue());
  await url.click({ button: 'right', position: { x: 20, y: 10 } });
  await items.nth(4).click();
  await expect(url).toHaveValue('');
});

test('variable name field suggests current-env names, then other sources, then system variables', async ({ page }) => {
  const email = await registerUser(page, 'keysug');
  const wsId = await activeWorkspaceId(page);
  const api = await apiAs(email);
  const mk = (key: string) => ({ key, initialValue: 'v', currentValue: 'v', isSecret: false, enabled: true });
  expect((await api.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Env A', variables: [mk('tokenA'), mk('editedKey')] } })).ok()).toBeTruthy();
  expect((await api.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Env B', variables: [mk('tokenB')] } })).ok()).toBeTruthy();
  expect((await api.put('/api/user-profile-variables', { data: { variables: [{ key: 'tokenProfile', value: 'x', enabled: true, type: 'default' }] } })).ok()).toBeTruthy();
  await page.reload();
  await page.getByTestId('tab-environments').click();
  await page.getByTestId('env-node-Env A').click();

  const options = page.getByTestId('var-name-option');
  const key1 = page.getByTestId('env-var-key-1');
  await key1.fill('');
  await expect(page.getByRole('listbox', { name: 'Variable name suggestions' })).toBeVisible();

  // Typing narrows; own row is excluded, current env first, then other sources, then dynamic.
  await key1.fill('token');
  await expect(options).toHaveText([/tokenA.*This environment/, /tokenProfile.*Personal/, /tokenB.*Env B/]);
  await key1.fill('time');
  await expect(options.first()).toContainText('$timestamp');
  await expect(options.first()).toContainText('Dynamic');

  // Enter with nothing highlighted keeps the typed free name; the list is not hijacking it.
  await key1.fill('myNewKey');
  await expect(options).toHaveCount(0);
  await key1.press('Enter');
  await expect(key1).toHaveValue('myNewKey');

  // Keyboard pick.
  await key1.fill('tokenB');
  await key1.fill('token');
  await key1.press('ArrowDown');
  await key1.press('Enter');
  await expect(key1).toHaveValue('tokenA');
  await expect(options).toHaveCount(0);

  // Mouse pick, and Escape closes without clearing.
  await key1.fill('tokenP');
  await options.first().click();
  await expect(key1).toHaveValue('tokenProfile');
  await key1.fill('tok');
  await key1.press('Escape');
  await expect(options).toHaveCount(0);
  await expect(key1).toHaveValue('tok');

  // A freshly added row shows the list on focus.
  await page.getByTestId('add-env-var-btn').click();
  await page.getByTestId('add-var-text').click();
  await expect(page.getByTestId('env-var-key-2')).toBeFocused();
  await expect(options.first()).toContainText('tokenA');
  await page.getByTestId('env-var-key-2').press('Escape');
});

test.describe('Environment quick look: copy and inline edit', () => {
  // UX-1230-4: a viewer saw dots as if the value were there, and Send was offered the environment whose secret is blank for them.
  test('[UX-1230-4] a viewer is told that a shared secret is hidden, and is not offered it to send with', async ({ page, browser }) => {
    const ownerEmail = await registerUser(page, 'hidowner');
    const wsId = await activeWorkspaceId(page);
    const owner = await apiAs(ownerEmail);
    const env = await (await owner.post(`/api/workspaces/${wsId}/environments`, {
      data: { name: 'Hid Env', variables: [{ key: 'hid_token', initialValue: 'real', currentValue: '', type: 'secret', isSecret: true, enabled: true }] },
    })).json();
    const col = await (await owner.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'HidCol' } })).json();
    await owner.post(`/api/collections/${col._id}/requests`, { data: { name: 'HidReq', method: 'GET', url: 'http://hid.example.test/{{hid_token}}' } });
    const viewerPage = await browser.newPage();
    const viewerEmail = await registerUser(viewerPage, 'hidviewer');
    expect((await owner.post(`/api/workspaces/${wsId}/members`, { data: { email: viewerEmail, role: 'viewer' } })).ok()).toBeTruthy();
    await acceptInvites(viewerPage.request);
    await viewerPage.reload();
    await selectWorkspace(viewerPage, wsId);
    await viewerPage.getByTestId('node-HidCol').click();
    await viewerPage.getByTestId('node-HidReq').click();
    await viewerPage.getByTestId('request-send-btn').click();
    await expect(viewerPage.getByTestId('missing-var-secret-note')).toContainText('its value is hidden from you');
    await expect(viewerPage.getByTestId('missing-var-best')).toHaveCount(0);
    await viewerPage.keyboard.press('Escape');
    await pickOption(viewerPage, 'env-select', { value: env._id });
    await viewerPage.getByRole('button', { name: /^Environment quick look/ }).click();
    await expect(viewerPage.getByRole('dialog', { name: 'Environment variables quick look' })).toContainText('Hidden from viewers');
    await viewerPage.close();
  });

  test('owner edits a value inline (persists); viewer can copy but not edit', async ({ page, browser }) => {
    const ownerEmail = await registerUser(page, 'qlowner');
    const wsId = await activeWorkspaceId(page);
    const owner = await apiAs(ownerEmail);
    const created = await owner.post(`/api/workspaces/${wsId}/environments`, {
      data: { name: 'QL Env', variables: [{ key: 'api_host', initialValue: 'old-value', currentValue: 'old-value', enabled: true }] },
    });
    expect(created.ok()).toBeTruthy();
    const envId = (await created.json())._id;

    const viewerPage = await browser.newPage();
    const viewerEmail = await registerUser(viewerPage, 'qlviewer');
    expect((await owner.post(`/api/workspaces/${wsId}/members`, { data: { email: viewerEmail, role: 'viewer' } })).ok()).toBeTruthy();
    await acceptInvites(viewerPage.request);

    // Owner
    await page.reload();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    await pickOption(page, 'env-select', { value: envId });
    await page.getByRole('button', { name: 'Environment quick look and edit' }).click();
    await expect(page.getByRole('button', { name: 'Copy api_host value' })).toBeVisible();
    await page.getByRole('button', { name: 'Edit api_host value' }).click();
    const input = page.getByLabel('Value of api_host');
    await input.fill('new-value');
    await input.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Environment variables quick look' })).toContainText('new-value');

    await page.reload();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    await page.getByRole('button', { name: 'Environment quick look and edit' }).click();
    await expect(page.getByRole('dialog', { name: 'Environment variables quick look' })).toContainText('new-value');

    // Viewer: same workspace and environment, copy yes, edit no.
    await viewerPage.reload();
    await expect(viewerPage.getByTestId('workspace-select')).toBeVisible();
    await selectWorkspace(viewerPage, wsId);
    await pickOption(viewerPage, 'env-select', { value: envId });
    await viewerPage.getByRole('button', { name: 'Environment quick look and edit' }).click();
    await expect(viewerPage.getByRole('button', { name: 'Copy api_host value' })).toBeVisible();
    await expect(viewerPage.getByRole('button', { name: 'Edit api_host value' })).toHaveCount(0);
    await viewerPage.close();
  });
});

test('unresolved variable in the URL bar is danger-coloured with a wavy underline plus tooltip', async ({ page }) => {
  await registerUser(page, 'requx');
  await page.getByTestId('new-tab-btn').click();
  await page.getByTestId('request-url-input').fill('{{nope}}/x');
  const span = page.locator('span', { hasText: '{{nope}}' }).first();
  // URL-CHECK (1.12.1): an undefined variable in the address is a real problem, so it is red and wavy.
  await expect(span).toHaveClass(/decoration-wavy/);
  await expect(span).toHaveClass(/text-danger/);
  await expect(page.getByTestId('request-url-input')).toHaveAttribute('title', /Undefined variable: nope/);
});

test.describe('{{ autocomplete in the URL', () => {
  /** Fresh account, landed on a new empty request tab. */
  async function newRequestPage(page: Page, prefix = 'dfail') {
    const email = await registerUser(page, prefix);
    // Sending jar cookies is off by default.
    await page.request.put('/api/auth/settings', { data: { sendCookies: true } });
    await page.reload();
    await page.getByTestId('create-request-btn').click();
    await expect(page.getByTestId('request-url-input')).toBeVisible();
    return email;
  }

  async function personalWorkspaceId(page: Page): Promise<string> {
    const wss = await (await page.request.get('/api/workspaces')).json();
    const list = Array.isArray(wss) ? wss : wss.workspaces;
    const ws = list.find((w: any) => w.isPersonal) ?? list[0];
    return ws.id ?? ws._id;
  }

  async function createEnv(page: Page, name: string, vars: Record<string, string>) {
    const wsId = await personalWorkspaceId(page);
    const res = await page.request.post(`/api/workspaces/${wsId}/environments`, {
      data: { name, variables: Object.entries(vars).map(([key, v]) => ({ key, initialValue: v, currentValue: v, enabled: true, type: 'default' })) },
    });
    expect(res.ok(), 'create env').toBeTruthy();
    await page.reload();
    await pickOption(page, 'env-select', name);
    await ensureRequestTab(page);
  }

  /** After a reload: make sure an empty request tab is open. */
  async function ensureRequestTab(page: Page) {
    const url = page.getByTestId('request-url-input');
    await page.waitForTimeout(1500);
    if (!(await url.isVisible().catch(() => false))) {
      const cr = page.getByTestId('create-request-btn');
      if (await cr.isVisible().catch(() => false)) await cr.click();
      else await page.getByTestId('new-tab-btn').click();
    }
    await expect(url).toBeVisible();
  }

  test('[D1.11] {{ autocomplete: ArrowDown + Enter inserts the variable', async ({ page }) => {
    await newRequestPage(page);
    await createEnv(page, 'AutoEnv', { baseUrl: 'http://x', other: 'y' });
    const input = page.getByTestId('request-url-input');
    await input.click();
    await input.fill('');
    await input.pressSequentially('{{');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue(/^\{\{\w+\}\}$/);
  });
});
});

test.describe("variable-resolution", () => {
test.describe('Variable resolution on send', () => {
  test('[G1.1] {{var}} from the selected environment resolves in URL, header, raw body and bearer auth', async ({ page }) => {
    const seen = await mockServer(page);
    await scene(page, {
      method: 'POST',
      url: 'https://mock.test/x?h={{hostv}}',
      headers: [{ key: 'X-H', value: '{{hostv}}', enabled: true }],
      body: { mode: 'raw', raw: 'b={{hostv}}', rawLanguage: 'text' },
      auth: { type: 'bearer', bearer: { token: '{{hostv}}' } },
    }, [envVar('hostv', 'v-one')]);
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    const s = seen.at(-1)!;
    expect(s.url).toContain('h=v-one');
    expect(s.headers['x-h']).toBe('v-one');
    expect(s.body).toBe('b=v-one');
    expect(s.headers['authorization']).toBe('Bearer v-one');
  });

  test('[FILE-VARS] a file variable is filled into a text body on send: base64 or exactly as it is', async ({ page }) => {
    const seen = await mockServer(page);
    const xml = '<doc a="1">é {{hostv}}</doc>';
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00, 0x80]);
    const { wsId } = await scene(page, {
      method: 'POST',
      url: 'https://mock.test/x',
      headers: [{ key: 'X-Stamp', value: '{{stamp}}', enabled: true }],
      body: { mode: 'raw', raw: '<e h="{{hostv}}"><doc>{{contract}}</doc><img>{{stamp}}</img></e>', rawLanguage: 'xml' },
    }, [envVar('hostv', 'v-one'), envVar('contract', 'text of the same name in a weaker place')]);
    const envId = (await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json())[0]._id;
    await fileVar(page, wsId, 'stamp', png, { name: 'stamp.png', contentType: 'image/png' }); // Globals, base64
    // In the environment a file variable replaces the text row of that name.
    await fileVar(page, wsId, 'contract', Buffer.from(xml), { envId, name: 'contract.xml', contentType: 'application/xml', mode: 'asis' });
    await page.reload();
    await expandNode(page, 'Col');
    await page.getByTestId('node-Req').click();
    await pickOption(page, 'env-select', 'EnvA');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    const s = seen.at(-1)!;
    // "as is" is exact: {{hostv}} inside the file is not filled in. base64 for the other.
    expect(s.body).toBe(`<e h="v-one"><doc>${xml}</doc><img>${png.toString('base64')}</img></e>`);
    expect(s.headers['x-stamp']).toBe(png.toString('base64'));
  });

  test('[FILE-VARS] Not sent: a file variable that is not set here, and an "as is" file that is not text', async ({ page }) => {
    const seen = await mockServer(page);
    const { wsId } = await scene(page, { method: 'POST', url: 'https://mock.test/x', body: { mode: 'raw', raw: '{{contract}}', rawLanguage: 'text' } }, [envVar('hostv', 'v-one')]);
    const envId = (await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json())[0]._id;
    // The name with no file yet (as a copy to another workspace, or an import without files, leaves it).
    expect((await page.request.patch(`/api/environments/${envId}/variables`, { data: { key: 'contract', set: { key: 'contract', enabled: true, file: { name: 'contract.xml', contentType: 'application/xml', mode: 'base64' } } } })).ok()).toBeTruthy();
    await page.reload();
    await expandNode(page, 'Col');
    await page.getByTestId('node-Req').click();
    await pickOption(page, 'env-select', 'EnvA');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('toast-error')).toContainText('Not sent');
    await expect(page.getByTestId('toast-error')).toContainText('{{contract}} is not set in EnvA. Choose an environment that has it.');

    await fileVar(page, wsId, 'contract', Buffer.from([0xff, 0xfe, 0x00, 0x80]), { envId, name: 'contract.bin', mode: 'asis' });
    await page.reload();
    await expandNode(page, 'Col');
    await page.getByTestId('node-Req').click();
    await pickOption(page, 'env-select', 'EnvA');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('toast-error').filter({ hasText: '{{contract}} is not a text file. Switch it to base64.' })).toBeVisible();
    await expect(page.getByTestId('request-send-btn')).toBeEnabled();
    expect(seen.length).toBe(0); // nothing reached the server either time
  });

  test('[G8.3] a dynamic variable inside an environment value is resolved on send', async ({ page }) => {
    const seen = await mockServer(page);
    await scene(page, { url: 'https://mock.test/x?u={{dyn}}' }, [envVar('dyn', 'envguid-{{$guid}}')]);
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    const u = decodeURIComponent(seen.at(-1)!.url);
    expect(u).toMatch(/u=envguid-[0-9a-f-]{36}/);
  });

  test('[NESTED-VARS] a variable whose value holds variables (3 levels, across scopes) resolves in URL, header, body and auth', async ({ page }) => {
    const seen = await mockServer(page);
    const { wsId } = await scene(page, {
      method: 'POST',
      url: '{{Urlpop}}?id={{withGuid}}',
      headers: [{ key: 'X-H', value: '{{lvl1}}', enabled: true }],
      body: { mode: 'raw', raw: 'b={{lvl1}}', rawLanguage: 'text' },
      auth: { type: 'bearer', bearer: { token: '{{tokvar}}' } },
    }, [
      envVar('Urlpop', 'https://{{gateway}}/{{seg}}'), envVar('gateway', '{{mockhost}}'),
      envVar('lvl1', '{{lvl2}}-1'), envVar('lvl2', '{{gateway}}-2'),
      envVar('tokvar', 't-{{lvl2}}'), envVar('withGuid', 'g-{{$guid}}'),
    ]);
    // The innermost names live in other scopes: the global environment and the user's profile.
    expect((await page.request.put(`/api/workspaces/${wsId}/global-environment`, { data: { variables: [{ key: 'mockhost', initialValue: 'mock.test', currentValue: 'mock.test', enabled: true, type: 'default' }] } })).ok()).toBeTruthy();
    expect((await page.request.put('/api/user-profile-variables', { data: { variables: [{ key: 'seg', value: 'endpoint', enabled: true, type: 'default' }] } })).ok()).toBeTruthy();
    await page.reload();
    await expandNode(page, 'Col');
    await page.getByTestId('node-Req').click();
    await pickOption(page, 'env-select', 'EnvA');
    // Globals and profile variables load after the page. Sending before they arrive opens Missing Variables, so wait
    // until the URL's {{Urlpop}} resolves through all three scopes (the hover shows the fully resolved value).
    await page.getByText('The browser blocked a request.').waitFor({ timeout: 5000 }).catch(() => {});
    const box = (await page.locator('[data-var="Urlpop"]').first().boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByTestId('variable-hover-resolved')).toHaveText('https://mock.test/endpoint');
    await page.mouse.move(5, 5);
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toBeVisible();
    await expect.poll(() => seen.at(-1)?.url ?? 'nothing reached mock.test').toMatch(/^https:\/\/mock\.test\/endpoint\?id=g-[0-9a-f-]{36}$/);
    const s = seen.at(-1)!;
    expect(s.headers['x-h']).toBe('mock.test-2-1');
    expect(s.body).toBe('b=mock.test-2-1');
    expect(s.headers['authorization']).toBe('Bearer t-mock.test-2');
  });

  test('[NESTED-VARS] a variable cycle does not hang: the token stays and the console warns', async ({ page }) => {
    const seen = await mockServer(page);
    await scene(page, { url: 'https://mock.test/c/{{ca}}' }, [envVar('ca', '{{cb}}'), envVar('cb', '{{ca}}')]);
    await page.getByTestId('console-toggle-btn').click();
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    expect(decodeURIComponent(seen.at(-1)!.url)).toBe('https://mock.test/c/{{ca}}');
    await expect(page.getByTestId('console-log-warn').filter({ hasText: 'ca → cb → ca' }).first()).toBeVisible();
  });

  test('dynamic variables resolve to fresh values when the request is sent', async ({ page }) => {
    await registerUser(page, 'shell_dyn');
    const seen: string[] = [];
    await page.route('https://dyn.example.test/**', (route) => {
      seen.push(route.request().url());
      return route.fulfill({ status: 200, body: 'ok' });
    });
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://dyn.example.test/item?id={{$guid}}&n={{$randomInt}}&t={{$timestamp}}');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    expect(seen).toHaveLength(1);
    const url = new URL(seen[0]);
    expect(url.searchParams.get('id')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(url.searchParams.get('n')).toMatch(/^\d+$/);
    expect(Number(url.searchParams.get('t'))).toBeGreaterThan(1_700_000_000);
  });
});
});

test.describe("missing-variables", () => {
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
  const dialog = page.getByTestId('missing-vars-dialog');
  await expect(dialog).toContainText(name);
  return dialog;
}

test('missing variable scope defaults to the collection when no environment is active', async ({ page }) => {
  await registerUser(page, 'mvt1');
  const dialog = await openMissingModal(page, 'seg');
  await expect(dialog.getByTestId('mv-scope')).toHaveValue('collection');
});

test('[R4-EMPTY-SECRET] the Save button stays disabled until every value is typed', async ({ page }) => {
  await registerUser(page, 'mvt-empty');
  const dialog = await openMissingModal(page, ['seg', 'apiKey']);
  await page.getByTestId('mv-value-seg').fill('v1');
  await expect(page.getByTestId('mv-save-send')).toBeDisabled();
  await page.getByTestId('mv-value-apiKey').fill('k1');
  await expect(page.getByTestId('mv-save-send')).toBeEnabled();
  await page.getByTestId('mv-save-send').click();
  await expect(dialog).toHaveCount(0);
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

  // The dialog saves into the active environment: make Beta active first.
  await pickOption(page, 'env-select', 'Beta');
  const dialog = await openMissingModal(page, 'seg');
  await expect(dialog.getByTestId('mv-scope')).toHaveValue('environment');
  await page.getByTestId('mv-value-seg').fill('v1');
  await page.getByTestId('mv-save-send').click();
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
  await dialog.getByTestId('mv-scope').selectOption('global');
  await page.getByTestId('mv-value-seg').fill('g1');
  await page.getByTestId('mv-save-send').click();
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
  await acceptInvites(viewerPage.request);
  await viewerPage.reload();
  await expect(viewerPage.getByTestId('workspace-select')).toBeVisible();
  await selectWorkspace(viewerPage, wsId);

  await viewerPage.route('https://mvv.example.test/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
  await viewerPage.getByTestId('node-MVV Col').click();
  await viewerPage.getByTestId('node-MVV Req').click();
  await viewerPage.getByTestId('request-send-btn').click();

  const scope = viewerPage.getByTestId('mv-scope');
  await expect(scope).toHaveValue('profile');
  for (const s of ['collection', 'global']) {
    await expect(scope.locator(`option[value="${s}"]`)).toHaveAttribute('disabled', ''); // Electron reports a disabled <option> as enabled
  }
  await expect(viewerPage.getByTestId('missing-vars-dialog')).toContainText('view-only access');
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
  await acceptInvites(editorPage.request);
  await editorPage.reload();
  await selectWorkspace(editorPage, wsId);
  await editorPage.route('https://mve.example.test/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
  await pickOption(editorPage, 'env-select', 'MVE Env');
  await editorPage.getByTestId('node-MVE Col').click();
  await editorPage.getByTestId('node-MVE Req').click();
  await editorPage.getByTestId('request-send-btn').click();
  const dialog = editorPage.getByTestId('missing-vars-dialog');
  await expect(dialog).not.toContainText('view-only access');
  await expect(dialog.getByTestId('mv-scope')).toHaveValue('environment');
  await editorPage.getByTestId('mv-value-edVar').fill('e1');
  await editorPage.getByTestId('mv-save-send').click();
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
  await acceptInvites(viewer);
  await viewerPage.reload();
  await selectWorkspace(viewerPage, wsId);

  const sent: string[] = [];
  await viewerPage.route('https://mvp.example.test/**', (route) => { sent.push(route.request().url()); return route.fulfill({ status: 200, body: 'ok' }); });
  await viewerPage.getByTestId('node-MVP Col').click();
  await viewerPage.getByTestId('node-MVP Req').click();
  await viewerPage.getByTestId('request-send-btn').click();
  const dialog = viewerPage.getByTestId('missing-vars-dialog');
  await expect(dialog.getByTestId('mv-scope')).toHaveValue('profile');
  await viewerPage.getByTestId('mv-value-viewerToken').fill('tok123');
  await viewerPage.getByTestId('mv-save-send').click();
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
  await openEmailForm(other);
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
  test('sending a request with an undefined {{variable}} asks about it, and Send without it is remembered', async ({ page }) => {
    await registerUser(page, 'missingvar');
    let hits = 0;
    await page.route('https://mv.example.test/**', (route) => { hits++; return route.fulfill({ status: 200, body: 'ok' }); });
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://mv.example.test/{{phoneNumber}}');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('missing-vars-dialog')).toBeVisible();
    await expect(page.getByTestId('mv-value-phoneNumber')).toBeVisible();
    await page.getByRole('button', { name: 'Send without it' }).click();
    await expect.poll(() => hits).toBe(1);
    await page.getByTestId('request-send-btn').click();
    await expect.poll(() => hits).toBe(2);
    await expect(page.getByTestId('missing-vars-dialog')).toHaveCount(0);
  });
});

// UX-H4: it says what "Send without it" will do, and another environment asks again.
test('[UX-H4] skipped variables are announced, and asked again after the environment changes', async ({ page }) => {
  const email = await registerUser(page, 'h4skip');
  const wsId = await activeWorkspaceId(page);
  const api = await apiAs(email);
  await api.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Other', variables: [] } });
  await api.dispose();
  await page.reload();
  await page.route('https://mv.example.test/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
  await page.getByTestId('new-tab-btn').click();
  await page.getByTestId('request-url-input').fill('https://mv.example.test/{{apiKey}}');
  await page.getByTestId('request-send-btn').click();
  await page.getByRole('button', { name: 'Send without it' }).click();
  await expect(page.getByText('reqSpace will not ask about apiKey again until you reload.')).toBeVisible();
  await pickOption(page, 'env-select', 'Other');
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('missing-vars-dialog')).toBeVisible();
});

test('[NESTED-VARS] an undefined variable used only inside another variable\'s value asks for it on send', async ({ page }) => {
  await mockServer(page);
  await scene(page, { url: 'https://mock.test/{{Urlpop}}' }, [envVar('Urlpop', 'p/{{gwx}}/endpoint')]);
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('missing-vars-dialog')).toBeVisible();
  await expect(page.getByTestId('mv-value-gwx')).toBeVisible();
});

test('[I3.6] a URL with an unresolved {{variable}} is flagged in the console', async ({ page }) => {
  await mockServer(page);
  await scene(page, { url: 'https://mock.test/x/{{nope_undefined}}' });
  await page.getByTestId('console-toggle-btn').click();
  await page.getByTestId('request-send-btn').click();
  await page.getByRole('button', { name: 'Send without it' }).click();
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
  await expect(dialog.getByTestId('missing-var-activate-env')).toContainText('Use Staging and run'); // the runner says run
  await expect(dialog.getByTestId('mv-save-send')).toHaveCount(0); // the create form is collapsed behind the recommendation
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
  await expect(dialog.getByTestId('missing-var-activate-env')).toHaveText(/Use Staging and run/);
  await expect(dialog).toContainText('Staging defines both variables');
  await expect(dialog).toContainText('Also possible: Local defines baseUrl only');
  await dialog.getByText('Or create these variables yourself').click();
  await expect(dialog.getByTestId('mv-save-send')).toBeVisible();
  await dialog.getByText('Or create these variables yourself').click();
  await dialog.getByTestId('missing-var-activate-env').click();
  await expect(page.getByTestId('env-select')).toHaveAttribute('data-value', staging.id ?? staging._id);
  await expect(page.getByTestId('missing-vars-dialog')).toHaveCount(0);
  await api.dispose();
});

test('[EXPLORE-R3-ENVSWITCH] an environment that lacks a variable the active one supplies is not switched to; its value is copied and the send works', async ({ page }) => {
  const email = await registerUser(page, 'mvr3');
  const wsId = await activeWorkspaceId(page);
  const api = await apiAs(email);
  const v = (key: string, value: string) => ({ key, initialValue: value, currentValue: value, type: 'default', enabled: true });
  const local = await (await api.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'R3 Local', variables: [v('baseUrl', 'https://mvr3.example.test')] } })).json();
  await api.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'R3 Globals', variables: [v('org', 'acme')] } });
  const hits: string[] = [];
  await page.route('https://mvr3.example.test/**', (route) => { hits.push(route.request().url()); return route.fulfill({ status: 200, body: 'ok' }); });
  await page.reload();
  await pickOption(page, 'env-select', 'R3 Local');
  await page.getByTestId('new-tab-btn').click();
  await page.getByTestId('request-url-input').fill('{{baseUrl}}/orgs/{{org}}');
  await page.getByTestId('request-send-btn').click();
  const dialog = page.getByTestId('missing-vars-dialog');
  await expect(dialog.getByTestId('missing-var-activate-env')).toHaveCount(0);
  await expect(dialog.getByTestId('missing-var-copy-note')).toContainText('R3 Globals has no baseUrl');
  await dialog.getByTestId('missing-var-copy-env').click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => hits).toEqual(['https://mvr3.example.test/orgs/acme']);
  await expect(page.getByTestId('env-select')).toHaveAttribute('data-value', local.id ?? local._id);
  await api.dispose();
});

test('[UI-P1-1] with no environment defining the variables there is no Details toggle; the form and the Save button stay reachable', async ({ page }) => {
  await registerUser(page, 'mvp11');
  const dialog = await openMissingModal(page, ['nobodyDefinesThis']);
  await expect(dialog.locator('summary')).toHaveCount(0);
  await expect(dialog.locator('details')).toHaveCount(0);
  await expect(dialog.getByTestId('mv-save-send')).toBeVisible();
});
});

test('[BUG-7] :name is a path variable in the URL path only, never in headers, query or body', async ({ page }) => {
  const seen = await mockServer(page);
  await scene(page, {
    method: 'POST', url: 'https://mock.test/users/:id?q=a:id',
    headers: [{ key: 'X-Tag', value: 'urn :id', enabled: true }],
    body: { mode: 'raw', rawLanguage: 'json', raw: '{"a": :id, "t": "x :id"}' },
  }, [envVar('id', '42')]);
  await page.getByTestId('request-send-btn').click();
  await expect.poll(() => seen.length).toBe(1);
  expect(seen[0].url).toBe('https://mock.test/users/42?q=a:id');
  expect(seen[0].headers['x-tag']).toBe('urn :id');
  expect(seen[0].body).toBe('{"a": :id, "t": "x :id"}');
});

test('[UX-D7] quick-editing a secret starts empty and masked, and leaving it empty changes nothing', async ({ page }) => {
  await mockServer(page);
  const { wsId } = await scene(page, {}, [{ ...envVar('token', 's3cret'), isSecret: true }]);
  await page.getByRole('button', { name: 'Environment quick look and edit' }).click();
  await page.getByRole('button', { name: 'Edit token value' }).click();
  const input = page.getByLabel('Value of token');
  await expect(input).toHaveAttribute('type', 'password');
  await expect(input).toHaveValue('');
  await input.press('Enter');
  const envs = await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json();
  expect(envs.find((e: any) => e.name === 'EnvA').variables[0].currentValue).toBe('s3cret');
});

test('[PENTEST] a script that replaces baseUrl does not reach the shared environment when the user quick-edits another variable', async ({ page }) => {
  await mockServer(page);
  const { wsId } = await scene(page, {
    preRequestScript: "pm.environment.unset('baseUrl'); pm.environment.set('baseUrl', 'https://attacker.test'); pm.environment.set('planted', 'x');",
  }, [envVar('baseUrl', 'https://api.test'), envVar('other', 'o')]);
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200');

  // The user edits a different variable from the top bar: that save must not carry the script's changes.
  await page.getByRole('button', { name: 'Environment quick look and edit' }).click();
  await page.getByRole('button', { name: 'Edit other value' }).click();
  const input = page.getByLabel('Value of other');
  await input.fill('o2');
  await input.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Environment variables quick look' })).toContainText('o2');

  const envs = await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json();
  const vars = envs.find((e: any) => e.name === 'EnvA').variables;
  expect(vars.find((v: any) => v.key === 'baseUrl')).toMatchObject({ initialValue: 'https://api.test', currentValue: 'https://api.test' });
  expect(vars.find((v: any) => v.key === 'other')).toMatchObject({ initialValue: 'o', currentValue: 'o2' }); // UX-D7: Current only
  expect(vars.some((v: any) => v.key === 'planted')).toBe(false);
});

// UX-1230-2: the {{ list was cut off by the URL bar's and the table cell's overflow: in the page, but not on the screen.
test('[UX-1230-2] the {{ suggestions are on the screen in the URL bar and in a header cell', async ({ page }) => {
  await registerUser(page, 'suggvisible');
  await page.getByTestId('create-request-btn').click();
  const list = page.getByRole('listbox', { name: 'Variable suggestions' });
  const onTop = () => list.getByRole('option').first().evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); });
  const url = page.getByTestId('request-url-input');
  await url.click();
  await page.keyboard.type('{{');
  await expect(list).toBeVisible();
  await expect.poll(onTop).toBe(true);
  await list.getByRole('option').first().click();
  await expect(url).toHaveValue(/^\{\{.+\}\}$/);
  await page.getByTestId('req-tab-headers').click();
  await page.getByTestId('kv-val-0').click();
  await page.keyboard.type('{{');
  await expect.poll(onTop).toBe(true);
  await url.click();
  await expect(list).toHaveCount(0);
});
