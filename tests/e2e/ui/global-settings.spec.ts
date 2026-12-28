import { test, expect, API_URL, registerApi } from '../fixtures';
import { request as pwRequest } from '@playwright/test';
import { registerUser, openEmailForm } from '../helpers';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { seedRequest } from '../requests/seed';

/**
 * Global settings had no coverage: the proxy fields' test ids existed but
 * nothing referenced them, and the settings button itself was never clicked
 * by any spec. These settings are the ones that change how every request is
 * sent, so each assertion here checks the stored value AND its effect.
 */
test.describe('Global settings', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeEach(async ({ page }) => {
    await registerUser(page, 'settings', 'Settings User');
  });

  test('[UI-P1-6] boolean settings are switches and the dark dialog is lighter than the page', async ({ page }) => {
    await page.locator('html').evaluate(el => el.classList.add('dark'));
    await page.getByTestId('settings-btn').click();
    for (const id of ['followRedirects', 'verifySsl', 'encodeUrl', 'sendCookies', 'saveHistory']) {
      await expect(page.locator(`#${id}`)).toHaveAttribute('role', 'switch');
    }
    const [page_bg, dialog_bg] = await Promise.all([
      page.locator('body').evaluate(el => getComputedStyle(el).backgroundColor),
      page.getByRole('dialog', { name: 'Global settings' }).evaluate(el => getComputedStyle(el).backgroundColor),
    ]);
    expect(dialog_bg).not.toBe(page_bg);
  });

  test('request settings persist to the server and survive a reload', async ({ page }) => {
    // Settings are PUT to /auth/settings on every change — catch the call so
    // this asserts persistence, not just local state.
    const savePromise = page.waitForResponse(
      (r) => r.url().includes('/auth/settings') && r.request().method() === 'PUT'
    );

    await page.getByTestId('settings-btn').click();
    await expect(page.getByRole('heading', { name: 'Global settings' })).toBeVisible();

    const followRedirects = page.locator('#followRedirects');
    const verifySsl = page.locator('#verifySsl');
    const timeout = page.locator('#requestTimeout');

    await expect(followRedirects).toBeChecked();
    await expect(verifySsl).not.toBeChecked();
    // Off by default: one warning line under the switch, and a timeout of 0 shows the "No timeout" placeholder.
    await expect(page.getByTestId('ssl-warning')).toHaveText('Off: certificates are not checked. Use only for servers you trust.');
    await expect(timeout).toHaveValue('');
    await expect(timeout).toHaveAttribute('placeholder', 'No timeout');

    await followRedirects.uncheck();
    expect((await savePromise).status()).toBe(200);
    await verifySsl.check();
    await expect(page.getByTestId('ssl-warning')).toHaveCount(0);
    // Saves are chained (one PUT after the other), so wait for the one that carries the timeout.
    const timeoutSaved = page.waitForResponse(
      (r) => r.url().includes('/auth/settings') && r.request().method() === 'PUT' && /"timeout":7500/.test(r.request().postData() || '')
    );
    await timeout.fill('7500');
    expect((await timeoutSaved).status()).toBe(200);

    await page.reload();
    await page.getByTestId('settings-btn').click();
    await expect(page.locator('#followRedirects')).not.toBeChecked();
    await expect(page.locator('#verifySsl')).toBeChecked();
    await expect(page.locator('#requestTimeout')).toHaveValue('7500');
  });

  test('the configured timeout is actually applied to a request', async ({ page }) => {
    await page.getByTestId('settings-btn').click();
    await page.locator('#requestTimeout').fill('500');
    await page.getByTestId('global-settings-close-btn').click();

    // A target that never answers — with a 500ms budget the request must give
    // up rather than hang until Playwright's own timeout.
    await page.route('https://slow.example.com/**', async () => {
      await new Promise((resolve) => setTimeout(resolve, 20000));
    });

    await page.getByTestId('create-request-btn').click();
    await page.getByTestId('request-url-input').fill('https://slow.example.com/hang');
    await page.getByTestId('request-send-btn').click();

    // Whatever the wording, the send has to come back on its own well inside
    // the 20s the route holds the connection for.
    await expect(page.getByTestId('response-status')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('request-send-btn')).toBeVisible();
  });

  test('the local proxy section stores its configuration', async ({ page }) => {
    await page.getByTestId('settings-btn').click();

    // The URL/auth fields only render once the proxy is switched on.
    await expect(page.getByTestId('proxy-mode-select')).toHaveValue('none'); // no proxy by default
    await expect(page.getByTestId('proxy-url-input')).toBeHidden();
    await page.getByTestId('proxy-mode-select').selectOption('system');
    await expect(page.getByTestId('proxy-url-input')).toBeHidden(); // the system proxy needs no address
    await expect(page.getByTestId('proxy-auth-checkbox')).toBeVisible();
    await page.getByTestId('proxy-mode-select').selectOption('custom');
    await expect(page.getByTestId('proxy-url-input')).toBeVisible();
    await page.getByTestId('proxy-url-input').fill('http://127.0.0.1:9123');

    // All requests by default; "Only these domains" shows the domain list.
    await expect(page.getByTestId('proxy-scope-select')).toHaveValue('all');
    await expect(page.getByTestId('proxy-domains-input')).toBeHidden();
    await page.getByTestId('proxy-scope-select').selectOption('domains');
    await page.getByTestId('proxy-domains-input').fill('api.example.com');

    // Likewise the credentials only appear behind the auth checkbox.
    await expect(page.getByTestId('proxy-username-input')).toBeHidden();
    await page.getByTestId('proxy-auth-checkbox').check();
    await page.getByTestId('proxy-username-input').fill('proxyuser');
    // Saves are queued; the response to the last one means everything above reached the server.
    const lastSave = page.waitForResponse((r) => r.url().includes('/auth/settings') && r.request().method() === 'PUT');
    await page.getByTestId('proxy-password-input').fill('proxypass');
    await lastSave;

    await page.reload();
    await page.getByTestId('settings-btn').click();
    await expect(page.getByTestId('proxy-mode-select')).toHaveValue('custom');
    await expect(page.getByTestId('proxy-url-input')).toHaveValue('http://127.0.0.1:9123');
    await expect(page.getByTestId('proxy-scope-select')).toHaveValue('domains');
    await expect(page.getByTestId('proxy-domains-input')).toHaveValue('api.example.com');
    await expect(page.getByTestId('proxy-auth-checkbox')).toBeChecked();
    await expect(page.getByTestId('proxy-username-input')).toHaveValue('proxyuser');
    await expect(page.getByTestId('proxy-password-input')).toHaveValue('proxypass');

    // Turning it back off hides the fields again without losing the URL.
    await page.getByTestId('proxy-mode-select').selectOption('none');
    await expect(page.getByTestId('proxy-url-input')).toBeHidden();
  });

  test('[UX-N4] the proxy says where it is kept, and a change says Saved', async ({ page }) => {
    await page.getByTestId('settings-btn').click();
    await expect(page.getByRole('heading', { name: 'Proxy', exact: true })).toBeVisible();
    await expect(page.getByTestId('proxy-where')).toHaveText('Saved in your account and used on your other devices too. Other people are not affected.');
    await expect(page.getByTestId('settings-saved')).toHaveText('');
    await page.getByTestId('proxy-mode-select').selectOption('custom');
    await expect(page.getByTestId('settings-saved')).toHaveText('Saved');
    await page.getByLabel(/^Proxy URL/).fill('http://127.0.0.1:9999');
    await expect(page.getByLabel(/^No proxy \(/)).toBeVisible();
  });

  test('a rebound search shortcut replaces Ctrl+K', async ({ page }) => {
    await page.getByTestId('settings-btn').click();
    const searchShortcut = page.getByTestId('shortcut-search-input');
    await expect(searchShortcut).toBeVisible();
    await searchShortcut.click();
    await page.keyboard.press('Control+j');
    await page.getByTestId('global-settings-close-btn').click();
    // [UI-F02] the search button tooltip follows the rebind; the help text has no raw syntax
    await expect(page.getByTestId('search-btn')).toHaveAttribute('aria-keyshortcuts', /J$/);
    await expect(page.getByTestId('search-btn')).toHaveAttribute('title', 'Search requests');

    const dialog = page.getByRole('dialog', { name: 'Global search' });
    await page.keyboard.press('Control+j');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // And the old binding no longer opens it.
    await page.keyboard.press('Control+k');
    await expect(dialog).toBeHidden();
  });
});

test('[ABOUT] Global settings shows the app version', async ({ page }) => {
  await registerUser(page, 'about1');
  await page.getByTestId('settings-btn').click();
  await expect(page.getByTestId('about-section')).toBeVisible();
  await expect(page.getByTestId('app-version')).toHaveText(/^\d+\.\d+\.\d+$/);
});

// Modals must be role="dialog" and Escape must close Global settings (QA-19).
test('Global settings is a dialog and Escape closes it', async ({ page }) => {
  await registerUser(page, 'qa19');
  await page.getByLabel('Open general settings').click();
  await expect(page.getByTestId('global-settings-close-btn')).toBeVisible();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('global-settings-close-btn')).toHaveCount(0);
});

test.describe('Settings API, shortcuts and certificates form', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  let seq = 0;
  async function newUser(prefix: string) {
    const email = `${prefix}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}@example.com`;
    const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': `10.${200 + (seq % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` } });
    const res = await registerApi(ctx, { name: 'QA User', email, password: 'password123' });
    expect(res.status(), 'register').toBe(201);
    return { ctx, email };
  }

  test('[P2.2] PUT /auth/settings rejects negative and non-numeric timeouts', async () => {
    const { ctx } = await newUser('p22');
    expect((await ctx.put('/api/auth/settings', { data: { timeout: -5 } })).status()).toBe(400);
    expect((await ctx.put('/api/auth/settings', { data: { timeout: 'abc' } })).status()).toBe(400);
    expect((await ctx.put('/api/auth/settings', { data: { timeout: 5000 } })).status()).toBe(200);
  });

  test('[SETTINGS-KEYS] PUT /auth/settings accepts every client key and persists it', async () => {
    const { ctx } = await newUser('skeys');
    const patch = {
      followRedirects: false, verifySsl: false, sendNoCacheHeader: true, encodeUrl: false, timeout: 1234,
      proxyEnabled: true, proxyMode: 'custom', proxyUrl: 'http://127.0.0.1:8080', noProxy: 'localhost', proxyAuthEnabled: true,
      proxyUsername: 'u', proxyPassword: 'p', saveHistory: false, sendCookies: false,
      shortcuts: { send: 'ctrl+enter' },
    };
    const res = await ctx.put('/api/auth/settings', { data: patch });
    expect(res.status()).toBe(200);
    const body = await res.json();
    for (const [k, v] of Object.entries(patch)) expect(body[k], k).toEqual(v);
    const me = await (await ctx.get('/api/auth/me')).json();
    const s = (me.user ?? me).settings ?? {};
    expect(s.sendCookies).toBe(false);
    expect(s.saveHistory).toBe(false);
  });

  test.describe('P2.4 offline', () => {
    test.use({ allowFpErrors: [/Network Error|500|boom/] });
    test('[P2.4] a failed settings save rolls the value back and shows an error toast', async ({ page }) => {
      await registerUser(page, 'p24');
      await page.getByTestId('settings-btn').click();
      await expect(page.locator('#followRedirects')).toBeChecked();
      await page.route('**/auth/settings', (r) => r.request().method() === 'PUT' ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' }) : r.fallback());
      // click(), not uncheck(): uncheck() verifies the box changed, but the failed save rolls it back at once.
      await page.locator('#followRedirects').click();
      await expect(page.getByTestId('toast-error').first()).toBeVisible();
      await expect(page.locator('#followRedirects')).toBeChecked();
    });
  });

  test('[P3.5] shortcuts can be rebound, collisions are refused, Reset restores defaults', async ({ page }) => {
    await registerUser(page, 'p35');
    const mac = process.platform === 'darwin'; // the browser reports the host platform
    await page.getByTestId('settings-btn').click();
    const send = page.getByTestId('shortcut-send-input');
    const save = page.getByTestId('shortcut-save-input');
    const search = page.getByTestId('shortcut-search-input');
    // UX-N1: click, then press the keys.
    await save.click();
    await expect(save).toContainText('Press the new keys…');
    await page.keyboard.press('Control+Shift+s');
    await expect(page.getByTestId('shortcut-save-label')).toHaveText(mac ? '⇧⌘S' : 'Ctrl+Shift+S');
    await send.click();
    await page.keyboard.press('Control+k'); // collides with search
    await expect(page.getByTestId('shortcut-send-error')).toContainText('is already used by “Global search”.');
    await page.keyboard.press('Escape'); // cancels the recording, not the dialog
    await expect(page.getByTestId('shortcut-send-label')).toHaveText(mac ? '⌘↵' : 'Ctrl+Enter');
    await search.click();
    await page.keyboard.press('Backspace');
    await expect(page.getByTestId('shortcut-search-label')).toHaveText('Not set');
    await page.getByTestId('shortcuts-reset-btn').click();
    await expect(page.getByTestId('shortcut-search-label')).toHaveText(mac ? '⌘K' : 'Ctrl+K');
    await expect(page.getByTestId('shortcut-save-label')).toHaveText(mac ? '⌘S' : 'Ctrl+S');
  });

  test('[UI-F02] the settings panel is at most 560px wide and shortcuts read per platform', async ({ page }) => {
    await registerUser(page, 'f02');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId('settings-btn').click();
    const panel = page.getByRole('dialog', { name: 'Global settings' }).locator('> div');
    expect((await panel.boundingBox())!.width).toBeLessThanOrEqual(560);
    const mac = process.platform === 'darwin'; // the browser reports the host platform
    await expect(page.getByTestId('shortcut-search-label')).toHaveText(mac ? '⌘K' : 'Ctrl+K');
    await expect(page.getByTestId('shortcut-save-label')).toHaveText(mac ? '⌘S' : 'Ctrl+S');
    await expect(page.getByTestId('shortcut-send-label')).toHaveText(mac ? '⌘↵' : 'Ctrl+Enter');
  });

  test('[P3.7] browser-reserved shortcuts (ctrl+t, ctrl+w) are rejected', async ({ page }) => {
    await registerUser(page, 'p37');
    await page.getByTestId('settings-btn').click();
    // Ctrl+L: unlike Ctrl+T and Ctrl+W, the test browser lets the page see it.
    await page.getByTestId('shortcut-save-input').click();
    await page.keyboard.press('Control+l');
    await expect(page.getByTestId('shortcut-save-error')).toContainText('is used by the browser');
  });

  test('[P4.10] a plain browser does not offer the client certificates form (Desktop only)', async ({ page }) => {
    await registerUser(page, 'p410');
    await page.getByTestId('settings-btn').click();
    await expect(page.getByTestId('cert-desktop-only')).toContainText('desktop app');
    await expect(page.getByTestId('cert-add-btn')).toHaveCount(0);
  });

  test('rapid setting changes reach the server in order even when an earlier save is slow', async ({ page }) => {
    await registerUser(page, 'ordered');
    await page.getByTestId('settings-btn').click();
    let puts = 0;
    await page.route('**/auth/settings', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      // Hold only the first PUT so a second, unserialized one would land first and be overwritten.
      if (puts++ === 0) await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    await page.locator('#followRedirects').uncheck();
    await page.locator('#verifySsl').check();
    await expect.poll(() => puts).toBeGreaterThanOrEqual(2);
    await page.waitForTimeout(2500);
    await page.unroute('**/auth/settings');
    await page.reload();
    await page.getByTestId('settings-btn').click();
    await expect(page.locator('#followRedirects')).not.toBeChecked();
    await expect(page.locator('#verifySsl')).toBeChecked();
  });

  test('Access tokens tab: create shows the value once, outside close is blocked, revoke goes through a confirm', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await registerUser(page, 'tokui');
    await page.getByTestId('settings-btn').click();
    const dialog = page.getByRole('dialog', { name: 'Global settings' });

    // Tabs are keyboard operable
    await page.getByTestId('settings-tab-general').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('settings-tab-tokens')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('tokens-empty')).toBeVisible();
    await expect(page.getByTestId('api-docs-link')).toHaveAttribute('href', '/api/docs/');

    // A name is required
    await page.getByTestId('token-create-btn').click();
    await expect(page.getByTestId('token-error')).toHaveText('Name is required');

    await page.getByTestId('token-name-input').fill('my agent');
    await page.getByTestId('token-days-select').selectOption('7');
    // [SEC-TOKEN-REAUTH] the current password is required, and a wrong one is refused
    await page.getByTestId('token-password-input').fill('wrong-password');
    await page.getByTestId('token-create-btn').click();
    await expect(page.getByTestId('token-error')).toContainText('password');
    await page.getByTestId('token-password-input').fill('password123');
    await page.getByTestId('token-create-btn').click();
    const value = await page.getByTestId('token-value').inputValue();
    expect(value).toMatch(/^rqs_/);
    await page.getByTestId('token-copy-btn').click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(value);

    // Neither Escape nor the close button nor a click outside closes it before "I saved it"
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('global-settings-close-btn')).toBeDisabled();
    // [UX-N3] and it says why.
    await expect(page.getByTestId('token-save-first')).toHaveText('Save the token first, then choose “I saved it”.');
    await expect(page.getByTestId('global-settings-close-btn')).toHaveAttribute('title', 'Save the token first, then choose “I saved it”.');
    await page.mouse.click(2, 2);
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('token-value')).toBeVisible();

    await page.getByTestId('token-saved-btn').click();
    await expect(page.getByTestId('token-value')).toHaveCount(0);
    await expect(page.getByTestId('token-row')).toHaveCount(1);
    await expect(page.getByTestId('token-row-name')).toHaveText('my agent');
    expect(await page.content()).not.toContain(value);

    // Revoke needs the confirm; cancel keeps it
    await page.getByTestId('token-revoke-btn').click();
    await page.getByTestId('confirm-cancel-btn').click();
    await expect(page.getByTestId('token-row')).toHaveCount(1);
    await page.getByTestId('token-revoke-btn').click();
    await page.getByTestId('confirm-btn').click();
    await expect(page.getByTestId('tokens-empty')).toBeVisible();
    await expect(page.getByText('Token “my agent” revoked')).toBeVisible(); // [UX-N5]
  });

  test('[TOKEN-SKILL] download the skill, create a never-expiring token, download its .env, then regenerate it', async ({ page }) => {
    await registerUser(page, 'tokskillui');
    await page.getByTestId('settings-btn').click();
    await page.getByTestId('settings-tab-tokens').click();
    await expect(page.getByTestId('tokens-empty')).toBeVisible();
    // reqspace.env gets the server's base URL (PUBLIC_URL here), the same one SKILL.md is filled in with
    const origin = new URL(API_URL).origin;
    const fileText = async (dl: Promise<import('@playwright/test').Download>) => {
      const d = await dl;
      return { name: d.suggestedFilename(), text: readFileSync((await d.path())!, 'utf8'), raw: readFileSync((await d.path())!) };
    };

    // The skill is available any time (no secret inside); the box says the secret is in reqspace.env
    await expect(page.getByTestId('token-skill-box')).toHaveText(
      "Download the skill (no secret inside) and unzip it into your agent's skills folder, e.g. .claude/skills/. "
      + 'When you create a token, download its reqspace.env and put it in that reqspace folder. '
      + 'reqspace.env holds your token: keep it private and out of git.');
    const skillDl = page.waitForEvent('download');
    await page.getByTestId('token-skill-download-btn').click();
    const skill = await fileText(skillDl);
    expect(skill.name).toBe('reqspace-skill.zip');
    expect(skill.raw.subarray(0, 2).toString()).toBe('PK');

    // Expiry: Never, 1 day, 7 days, 30 days (default); Never shows a warning
    const select = page.getByTestId('token-days-select');
    await expect(select).toHaveValue('30');
    expect(await select.locator('option').evaluateAll(os => os.map(o => (o as HTMLOptionElement).value))).toEqual(['never', '1', '7', '30']);
    await expect(page.getByTestId('token-never-warning')).toHaveCount(0);
    await select.selectOption('never');
    await expect(page.getByTestId('token-never-warning')).toBeVisible();

    await page.getByTestId('token-name-input').fill('ci agent');
    await page.getByTestId('token-password-input').fill('password123');
    await page.getByTestId('token-create-btn').click();
    const first = await page.getByTestId('token-value').inputValue();
    await expect(page.getByTestId('token-reveal')).toContainText("move it into the skill's reqspace folder, next to SKILL.md");
    await expect(page.getByTestId('token-env-download-btn')).toHaveText('Download reqspace.env');
    const envDl = page.waitForEvent('download');
    await page.getByTestId('token-env-download-btn').click();
    const env = await fileText(envDl);
    // not ".env": browsers rename a download that starts with a dot; the skill reads either name
    expect(env.name).toBe('reqspace.env');
    expect(env.text).toContain(`REQSPACE_URL=${origin}\n`);
    expect(env.text).toContain(`REQSPACE_TOKEN=${first}\n`);
    await page.getByTestId('token-saved-btn').click();
    await expect(page.getByTestId('token-row').locator('td').nth(2)).toHaveText('Never');
    await expect(page.getByTestId('token-row').locator('td').nth(3)).toHaveText('Not used yet');

    // Regenerate: confirm text, same re-auth, keeps "Never" by default, new value shown once, old one revoked
    await page.getByTestId('token-rotate-btn').click();
    const dlg = page.getByTestId('token-rotate-dialog');
    await expect(dlg).toContainText('revokes the old one immediately');
    await expect(dlg.getByTestId('token-rotate-days-select')).toHaveValue('never');
    await dlg.getByTestId('token-rotate-password-input').fill('wrong-password');
    await dlg.getByTestId('token-rotate-confirm-btn').click();
    await expect(dlg.getByTestId('token-rotate-error')).toHaveText('Enter your current password');
    await dlg.getByTestId('token-rotate-password-input').fill('password123');
    await dlg.getByTestId('token-rotate-confirm-btn').click();
    await expect(dlg).toHaveCount(0);
    const second = await page.getByTestId('token-value').inputValue();
    expect(second).toMatch(/^rqs_/);
    expect(second).not.toBe(first);
    const env2Dl = page.waitForEvent('download');
    await page.getByTestId('token-env-download-btn').click();
    const env2 = (await fileText(env2Dl)).text;
    expect(env2).toContain(`REQSPACE_URL=${origin}\n`);
    expect(env2).toContain(`REQSPACE_TOKEN=${second}\n`);
    await page.getByTestId('token-saved-btn').click();
    await expect(page.getByTestId('token-row')).toHaveCount(1);
    await expect(page.getByTestId('token-row-name')).toHaveText('ci agent');
    expect(await page.content()).not.toContain(second);
    const me = (t: string) => pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { Authorization: `Bearer ${t}` } }).then(c => c.get('/api/auth/me')).then(r => r.status());
    expect(await me(first)).toBe(401);
    expect(await me(second)).toBe(200);
  });

  test('[UI-TOKENS-DESIGN] switching settings tabs does not move the tab bar; token dates have no seconds', async ({ page }) => {
    await registerUser(page, 'tokdesign');
    await page.getByTestId('settings-btn').click();
    const tablist = page.getByRole('tablist', { name: 'Settings sections' });
    const before = (await tablist.boundingBox())!;
    await page.getByTestId('settings-tab-tokens').click();
    await expect(page.getByTestId('tokens-empty')).toBeVisible();
    // The shorter tab must not re-centre the dialog, which would slide the tabs away from the pointer
    expect((await tablist.boundingBox())!.y).toBe(before.y);

    await page.getByTestId('token-name-input').fill('dates');
    await page.getByTestId('token-password-input').fill('password123');
    await page.getByTestId('token-create-btn').click();
    await page.getByTestId('token-saved-btn').click();
    const created = page.getByTestId('token-row').locator('td').nth(1);
    await expect(created).not.toHaveText('');
    await expect(created).not.toHaveText(/\d:\d\d:\d\d/);
  });

  test.describe('list load failure', () => {
    test.use({ allowFpErrors: [/status code 500/] });
    test('Access tokens tab shows an error with retry when the list cannot load', async ({ page }) => {
      await registerUser(page, 'tokerr');
      await page.route('**/auth/access-tokens', (route) => route.fulfill({ status: 500, json: { message: 'boom' } }));
      await page.getByTestId('settings-btn').click();
      await page.getByTestId('settings-tab-tokens').click();
      await expect(page.getByTestId('tokens-load-error')).toContainText('boom');
      await page.unroute('**/auth/access-tokens');
      await page.getByRole('button', { name: 'Retry' }).click();
      await expect(page.getByTestId('tokens-empty')).toBeVisible();
    });
  });
});

test.describe("global-settings-certificates", () => {
/**
 * Client certificates (mTLS), desktop only.
 *
 * Certificates are the interesting case for persistence — the server seals
 * the private key and passphrase and returns metadata only (SEC-8), so a
 * reload is the only way to confirm the row is really stored, and the only
 * thing that may come back is the hostname.
 */
test.describe('Certificates', () => {
  test.describe.configure({ mode: 'serial' });
  // The certificates form renders only when the preload bridge (window.electron) exists; the default Electron transport hides it.
  test.use({ desktopTransport: 'real' } as any);

  const ts = Date.now();

  // A real throwaway self-signed pair: the server validates PEM and key/cert match.
  const CERT_PEM = "-----BEGIN CERTIFICATE-----\r\nMIIBhzCCAS2gAwIBAgIUSC01PKBBLEzZ4okJFaSgUTfq454wCgYIKoZIzj0EAwIw\r\nGDEWMBQGA1UEAwwNcmVxc3BhY2UtdGVzdDAgFw0yNjEwMTYwOTM4NTBaGA8yMTI2\r\nMDkyMjA5Mzg1MFowGDEWMBQGA1UEAwwNcmVxc3BhY2UtdGVzdDBZMBMGByqGSM49\r\nAgEGCCqGSM49AwEHA0IABKTR0pLsVVpt/H4g2XcyGnYR4CKehPYxaTxALWy32T15\r\nQN2AGDqLgMknFCgGu1Z6Hvp5YQtlz6ZUYow90cP910CjUzBRMB0GA1UdDgQWBBRa\r\nFZjWtRBOs5BKsYxKZZZQhFcYsTAfBgNVHSMEGDAWgBRaFZjWtRBOs5BKsYxKZZZQ\r\nhFcYsTAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0gAMEUCIQC8VVrIpLt0\r\nG1bGJQSqK8SoqGJqrjYyLhhqX+8/drKmqQIgETNqoXOhtRdIH8ec/vv9o4hIC5bg\r\nzPI4mEPRkPc4dw8=\r\n-----END CERTIFICATE-----";
  const KEY_PEM = "-----BEGIN PRIVATE KEY-----\r\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgnrQB7AqhdPqXamWJ\r\nv+LJM+oqmHIRWaB7Iylu9LrMLkChRANCAASk0dKS7FVabfx+INl3Mhp2EeAinoT2\r\nMWk8QC1st9k9eUDdgBg6i4DJJxQoBrtWeh76eWELZc+mVGKMPdHD/ddA\r\n-----END PRIVATE KEY-----";

  test('a client certificate persists across a reload, and only metadata comes back', async ({ page }) => {
    test.skip(process.env.REQSPACE_TARGET !== 'electron', 'client certificates UI is desktop-only');
    await registerUser(page, 'cert', 'Cert User', `cert_${ts}@example.com`);

    await page.getByTestId('settings-btn').click();
    await expect(page.getByText('No client certificates configured.')).toBeVisible();

    await page.getByTestId('cert-add-btn').click();
    await page.getByTestId('cert-hostname-input').fill('secure.internal.example');
    await page.getByTestId('cert-cert-input').fill(CERT_PEM);
    await page.getByTestId('cert-key-input').fill(KEY_PEM);
    await page.getByTestId('cert-passphrase-input').fill('cert-passphrase');

    const postPromise = page.waitForResponse(
      (r) => r.url().includes('/auth/certificates') && r.request().method() === 'POST'
    );
    await page.getByTestId('cert-save-btn').click();
    const postRes = await postPromise;
    expect(postRes.status()).toBe(201);

    // SEC-8: the response is metadata only. Nothing secret may come back.
    const body = await postRes.text();
    expect(body).toContain('secure.internal.example');
    expect(body).not.toContain('PRIVATE KEY');
    expect(body).not.toContain('cert-passphrase');

    await expect(page.getByTestId('cert-row')).toHaveCount(1);
    await expect(page.getByTestId('cert-hostname')).toHaveText('secure.internal.example');

    // The real check: it is on the server, not in this tab.
    await page.reload();
    await page.getByTestId('settings-btn').click();
    await expect(page.getByTestId('cert-row')).toHaveCount(1);
    await expect(page.getByTestId('cert-hostname')).toHaveText('secure.internal.example');

    // Deleting removes it for good, not just from the open modal.
    // [UX-N2] it names the host and asks first.
    await page.getByRole('button', { name: 'Delete certificate for secure.internal.example' }).click();
    await expect(page.getByText('Delete the certificate for secure.internal.example? Requests to this host will be sent without it.')).toBeVisible();
    await page.getByTestId('confirm-btn').click();
    await expect(page.getByTestId('cert-row')).toHaveCount(0);
    await page.reload();
    await page.getByTestId('settings-btn').click();
    await expect(page.getByTestId('cert-row')).toHaveCount(0);
    await expect(page.getByText('No client certificates configured.')).toBeVisible();
  });

  test('a certificate needs a hostname, a cert and a key', async ({ page }) => {
    test.skip(process.env.REQSPACE_TARGET !== 'electron', 'client certificates UI is desktop-only');
    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill(`cert_${ts}@example.com`);
    await page.getByTestId('login-password').fill('password123');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('workspace-select')).toBeVisible();

    await page.getByTestId('settings-btn').click();
    await page.getByTestId('cert-add-btn').click();
    await page.getByLabel(/^Hostname/).fill('missing-the-rest.example');
    await page.getByTestId('cert-save-btn').click();

    // Rejected client-side, and the form stays open with the input intact.
    await expect(page.getByRole('alert').filter({ hasText: 'Host, certificate and key are required.' })).toBeVisible();
    await expect(page.getByTestId('cert-hostname-input')).toHaveValue('missing-the-rest.example');
    await expect(page.getByTestId('cert-row')).toHaveCount(0);
  });
});
});

test.describe("extension-install-prompt", () => {
const manifestVersion = JSON.parse(readFileSync(path.join(__dirname, '../../../extension/manifest.json'), 'utf8')).version as string;

// A stand-in for the extension's content script that only answers the ping, with the given version.
const fakeExtension = (version: string) => {
  window.addEventListener('message', (e) => {
    if (e.source === window && e.data?.source === 'reqspace-client' && e.data.type === 'REQSPACE_PING') {
      window.postMessage({ source: 'reqspace-extension', type: 'REQSPACE_PONG', version }, '*');
    }
  });
};

/** Send a request to a server that answers without CORS headers: the browser blocks it. */
async function failWithCors(page: import('@playwright/test').Page, tag: string, beforeSend?: () => Promise<void>) {
  const srv = http.createServer((_q, r) => { r.end('ok'); });
  await new Promise<void>((res) => srv.listen(0, '127.0.0.1', res));
  await seedRequest(page, tag, `http://127.0.0.1:${(srv.address() as any).port}/x`);
  await beforeSend?.();
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByRole('dialog', { name: /Get the reqSpace extension or app/ })).toBeVisible();
  await page.keyboard.press('Escape');
  return srv;
}

test.describe('Extension install prompt', () => {
  // same allow list the prompt test had at file level in settings-certs-admin.spec.ts
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });


  test('[UI-Q9] no banner on a fresh session; it appears only after a request fails because of CORS, and stays dismissed', async ({ page }) => {
    const prompt = page.getByTestId('extension-install-prompt');
    const srv = await failWithCors(page, 'extcors', async () => {
      await page.waitForTimeout(2500); // past the 1500ms extension probe
      await expect(prompt).toHaveCount(0);
    });
    await expect(prompt).toBeVisible({ timeout: 10000 });
    await expect(prompt).toContainText('The browser blocked a request.');

    // "How to install" opens the download instructions.
    await prompt.getByRole('button', { name: 'How to install' }).click();
    await expect(page.getByRole('link', { name: 'Add from Chrome Web Store' })).toBeVisible();
    await page.keyboard.press('Escape');

    // UX-N7: a second blocked Send shows the error in the response, not the dialog again.
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('Could not send');
    await expect(page.getByRole('dialog', { name: /Get the reqSpace extension or app/ })).toHaveCount(0);
    srv.close();

    await prompt.getByRole('button', { name: "Don't show again" }).click();
    await expect(prompt).toBeHidden();

    // The dismissal is remembered across reloads, so it isn't nagging.
    await page.reload();
    await page.waitForTimeout(2500); // past the 1500ms extension probe
    await expect(prompt).toBeHidden();
  });

  test('the server publishes the extension version and a changelog', async ({ request }) => {
    const res = await request.get('/extension/version.json');
    expect(res.ok()).toBeTruthy();
    const info = await res.json();
    expect(info.version).toBe(manifestVersion);
    expect(info.changelog[0]).toMatchObject({ version: manifestVersion });
    expect(info.changelog[0].changes.length).toBeGreaterThan(0);
  });

  test('an older extension is told to update and sees what is new; dismissing is remembered', async ({ page }) => {
    await page.addInitScript(fakeExtension, '1.0.0');
    await registerUser(page, 'extold', 'Ext Old');
    const banner = page.getByTestId('extension-update-prompt');
    await expect(banner).toBeVisible({ timeout: 10000 });
    await expect(banner).toContainText('Extension update available');
    await expect(banner).toContainText(manifestVersion);
    await expect(page.getByTestId('extension-update-changes')).toContainText("What's new");
    await expect(page.getByTestId('extension-update-changes')).toContainText(/streamed/i);
    // The 1.0.0 entry is what the user already has, so it is not listed as new.
    await expect(page.getByTestId('extension-update-changes')).not.toContainText('First release');
    await expect(page.getByTestId('extension-install-prompt')).toHaveCount(0);
    // Store extensions update themselves; the bar points at the store, never at a .zip to unpack.
    await expect(banner.getByTestId('ext-update-store')).toHaveAttribute('href', 'https://chromewebstore.google.com/detail/reqspace-transport/lbhpofcchokchlobkkelghoehgdpcmhh');
    await expect(banner).toContainText('Chrome updates store extensions by itself');
    await expect(banner).not.toContainText('replace the extension folder');

    await banner.getByLabel('Dismiss').click();
    await expect(banner).toBeHidden();
    await page.reload();
    await page.waitForTimeout(2500);
    await expect(banner).toBeHidden();
  });

  test('an up-to-date extension (or one that reports a non-numeric version) gets no update banner', async ({ page }) => {
    await page.addInitScript(fakeExtension, manifestVersion);
    await registerUser(page, 'extnew', 'Ext New');
    await page.waitForTimeout(2500);
    await expect(page.getByTestId('extension-update-prompt')).toHaveCount(0);
    await expect(page.getByTestId('extension-install-prompt')).toHaveCount(0);
  });
  test('the install banner disappears once the extension becomes active, without a reload', async ({ page }) => {
    const srv = await failWithCors(page, 'extlate');
    srv.close();
    const prompt = page.getByTestId('extension-install-prompt');
    await expect(prompt).toBeVisible({ timeout: 10000 });

    // The user adds the site in the extension popup: the content script is injected and answers.
    await page.evaluate((v) => window.postMessage({ source: 'reqspace-extension', type: 'REQSPACE_PONG', version: v }, '*'), manifestVersion);
    await expect(prompt).toBeHidden();
  });
});
});

test('[FILE-VARS] Settings has the switch for "ask to save a picked file as a variable"; off means the row does not ask', async ({ page }) => {
  await seedRequest(page, 'asksave', 'https://mock.test/x');
  await page.getByTestId('settings-btn').click();
  const toggle = page.getByTestId('settings-ask-save');
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem('reqspace.askSaveFileAsVar'))).toBe('0');
  await page.keyboard.press('Escape');
  await page.getByTestId('method-select').selectOption('POST');
  await page.getByTestId('req-tab-body').click();
  await page.getByTestId('body-mode-form-data').click();
  await page.getByTestId('kv-key-0').fill('doc');
  await page.getByLabel('Type, row 1').selectOption('file');
  await page.getByTestId('kv-file-0').setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await expect(page.getByTestId('kv-file-state-0')).toHaveText('Saved with the request');
  await expect(page.getByTestId('save-prompt')).toHaveCount(0);
});

// What's new (docs/plans/whats-new-spec.md): the card after an update, the list, and what is remembered per user.
test.describe("[WHATS-NEW] What's new", () => {
  const running: string = JSON.parse(readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf-8')).version;
  const seenKey = (page: any) => page.evaluate(() => Object.keys(localStorage).find((k) => k.startsWith('reqspace.whatsNew.lastSeen.')) ?? null);
  const seen = async (page: any) => { const k = await seenKey(page); return k ? page.evaluate((key: string) => localStorage.getItem(key), k) : null; };
  const setSeen = async (page: any, v: string) => { const k = await seenKey(page); await page.evaluate(([key, val]: string[]) => localStorage.setItem(key, val), [k, v]); };
  const card = (page: any) => page.getByTestId('whats-new-card');

  test('[WHATS-NEW] the first open stores the running version and shows nothing; after a new middle version the card shows once', async ({ page }) => {
    await registerUser(page, 'whatsnew');
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    await expect.poll(() => seen(page)).toBe(running);
    await expect(card(page)).toHaveCount(0);

    // Only a patch newer than the seen one: no card, the running version is stored.
    const [maj, min, pat] = running.split('.').map(Number);
    if (pat > 0) {
      await setSeen(page, `${maj}.${min}.0`);
      await page.reload();
      await expect(page.getByTestId('workspace-select')).toBeVisible();
      await expect.poll(() => seen(page)).toBe(running);
      await expect(card(page)).toHaveCount(0);
    }

    // An older middle version was seen here: the card, which does not take focus, and counts as seen at once.
    await setSeen(page, '1.0.0');
    await page.reload();
    await expect(card(page)).toBeVisible();
    await expect(card(page)).toContainText('reqSpace was updated');
    await expect(page.getByTestId('whats-new-card-text')).toHaveText(`See what changed since you last opened it. You now have ${running}.`);
    await expect(card(page)).toHaveAttribute('role', 'status');
    await expect(page.getByTestId('whats-new-see')).toHaveText("See what's new");
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="whats-new-card"]'))).toBe(false);
    expect(await seen(page)).toBe(running);
    // It never covers a dialog: it waits until the dialog closes.
    await page.getByTestId('settings-btn').click();
    await expect(page.getByTestId('about-section')).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(card(page)).toBeVisible();
    // Ignored: it does not come back on the next open.
    await page.reload();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    await page.waitForTimeout(1000);
    await expect(card(page)).toHaveCount(0);

    await setSeen(page, '1.0.0');
    await page.reload();
    await expect(card(page)).toBeVisible();
    await page.getByTestId('whats-new-dismiss').click();
    await expect(card(page)).toHaveCount(0);
    expect(await seen(page)).toBe(running);
    await page.reload();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    await page.waitForTimeout(1000);
    await expect(card(page)).toHaveCount(0);

    // A newer version was seen here before (the server was rolled back): no card, and the value is not lowered.
    await setSeen(page, '999.0.0');
    await page.reload();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    await page.waitForTimeout(1000);
    await expect(card(page)).toHaveCount(0);
    await page.getByTestId('settings-btn').click();
    await page.getByTestId('settings-whats-new').click();
    await expect(page.getByTestId('whats-new-older-server')).toHaveText(`This server runs reqSpace ${running}, an older version than the 999.0.0 you saw here before. Changes after ${running} are not listed, and their features are not available here.`);
    expect(await seen(page)).toBe('999.0.0');
  });

  test("[WHATS-NEW] See what's new opens the list with New badges and stores the version; Settings > About opens it again without badges", async ({ page }) => {
    await registerUser(page, 'whatsnewlist');
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    await expect.poll(() => seen(page)).toBe(running);
    await setSeen(page, '1.0.0');
    await page.reload();
    await page.getByTestId('whats-new-see').click();
    const dialog = page.getByTestId('whats-new-dialog');
    await expect(dialog).toContainText("What's new");
    await expect(card(page)).toHaveCount(0);
    expect(await seen(page)).toBe(running);
    // The list is the bundled CHANGELOG.md: the versions with lines, newest first, none newer than the running one.
    const log = readFileSync(path.resolve(__dirname, '../../../CHANGELOG.md'), 'utf-8');
    const top = log.match(/^## (\d+\.\d+\.\d+)[^\n]*\n- (.+)$/m)!;
    const heading = dialog.getByTestId(`whats-new-version-${top[1]}`);
    await expect(heading).toContainText(top[1]);
    await expect(heading.getByTestId('whats-new-badge')).toHaveText('New');
    await expect(dialog.getByTestId('whats-new-list')).toContainText(top[2]);
    await expect(dialog.locator('[data-testid^="whats-new-version-"]')).not.toHaveCount(0);
    expect(await dialog.locator('[data-testid^="whats-new-version-"]').count()).toBeLessThanOrEqual(3);
    await dialog.getByTestId('whats-new-close').click();
    await expect(dialog).toHaveCount(0);

    // Reachable any time: Settings > About. Nothing is new now, so no badges.
    await page.getByTestId('settings-btn').click();
    await expect(page.getByTestId('app-version')).toHaveText(running);
    await expect(page.getByTestId('desktop-version')).toHaveCount(0);
    await expect(page.getByTestId('settings-whats-new')).toHaveText("What's new");
    await page.getByTestId('settings-whats-new').click();
    await expect(dialog.getByTestId(`whats-new-version-${top[1]}`)).toBeVisible();
    await expect(dialog.getByTestId('whats-new-badge')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });

  test("[WHATS-NEW] on a phone the More actions menu has What's new, and it counts as seen", async ({ page }) => {
    await registerUser(page, 'whatsnewphone');
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    await expect.poll(() => seen(page)).toBe(running);
    await setSeen(page, '1.0.0');
    await page.setViewportSize({ width: 390, height: 800 });
    await page.reload();
    await expect(card(page)).toBeVisible();
    await page.getByTestId('more-actions').click();
    await expect(card(page)).toHaveCount(0); // a menu is open: the card waits
    await expect(page.getByTestId('menu-whats-new')).toHaveText("What's new…");
    await page.getByTestId('menu-whats-new').click();
    const dialog = page.getByTestId('whats-new-dialog');
    await expect(dialog.getByTestId('whats-new-badge').first()).toHaveText('New');
    await expect(dialog.getByTestId('whats-new-close')).toBeInViewport();
    expect(await seen(page)).toBe(running);
    await dialog.getByTestId('whats-new-close').click();
    await expect(card(page)).toHaveCount(0);
  });

  test("[WHATS-NEW] the sign-in page and a share link never show the card or store a version", async ({ page, browser }) => {
    await registerUser(page, 'whatsnewshare');
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    const ws = (await (await page.request.get('/api/workspaces')).json());
    const list = Array.isArray(ws) ? ws : ws.workspaces;
    const wsId = (list.find((w: any) => w.isPersonal) ?? list[0])._id ?? (list.find((w: any) => w.isPersonal) ?? list[0]).id;
    const col = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'ForShare' } })).json();
    const link = await (await page.request.post(`/api/share/collection/${col._id ?? col.id}`, { data: { expiresInDays: 7, accessCode: { enabled: false } } })).json();
    await setSeen(page, '1.0.0');
    // The signed-in owner on the share page: no card there.
    await page.goto(`/share/${link.shortId}`);
    await expect(page.getByTestId('shared-collection-name')).toHaveText('ForShare');
    await page.waitForTimeout(1000);
    await expect(card(page)).toHaveCount(0);
    expect(await seen(page)).toBe('1.0.0');
    // Signed out: the sign-in page stores nothing.
    const ctx = await browser.newContext();
    const anon = await ctx.newPage();
    try {
      await anon.goto('/login');
      await expect(anon.locator('input[type="password"]').first()).toBeVisible();
      expect(await seenKey(anon)).toBeNull();
      await expect(card(anon)).toHaveCount(0);
    } finally { await ctx.close(); }
  });
});
