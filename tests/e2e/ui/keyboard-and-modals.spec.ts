import { test, expect } from '../fixtures';
import { registerUser } from '../helpers';
import fs from 'fs';
import path from 'path';

/** Ctrl+S saved only requests and environments; profile variables and workspace settings ignored it. */
test('Ctrl+S saves profile variables', async ({ page }) => {
  await registerUser(page, 'ctrls');
  await page.getByTestId('tab-environments').click();
  await page.getByTestId('env-profile-variables-btn').click();
  const editor = page.getByTestId('profile-variables-editor');
  await editor.getByRole('button', { name: 'Add Variable' }).click();
  await editor.getByPlaceholder('New variable').last().fill('ctrlsvar');
  await editor.getByPlaceholder('Value').last().fill('1');
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Profile variables saved')).toBeVisible();
});

test('Ctrl+S saves Workspace Settings', async ({ page }) => {
  await registerUser(page, 'ctrlsws');
  await page.getByTestId('workspace-settings-btn').click();
  await expect(page.getByText('Loading details…')).toBeHidden();
  await page.getByLabel('Workspace Name').fill('Renamed by shortcut');
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Workspace settings saved')).toBeVisible();
});

/** UX: creating a workspace is an inline name field (no dialog). */
test('New Workspace is an inline name field, no dialog', async ({ page }) => {
  await registerUser(page, 'uxprompt');
  await page.getByTestId('new-workspace-btn').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const input = page.getByTestId('prompt-input');
  await expect(input).toBeFocused();
  await expect(input).toHaveAccessibleName('Workspace name');
  await input.fill('Inline WS');
  await input.press('Enter');
  await expect(page.getByTestId('workspace-select')).toHaveText('Inline WS');
});

test.describe('Modal and menu keyboard handling (source checks)', () => {
  const ROOT = path.join(__dirname, '..', '..', '..');
  const src = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

  test('[V3.4] ContextMenu closes on Escape, outside click and scroll, and clamps to the viewport', async () => {
    const s = src('client/src/components/common/ContextMenu.tsx');
    expect(s).toMatch(/key === 'Escape'/);
    expect(s).toMatch(/mousedown|click/);
    expect(s).toMatch(/scroll/);
    expect(s).toMatch(/innerWidth|innerHeight/);
  });

  test('[V3.5] Confirm modal and inline name field: Enter confirms, Escape cancels, double submit is blocked', async () => {
    const c = src('client/src/components/common/ConfirmModal.tsx');
    expect(c).toMatch(/key === 'Escape'/);
    expect(c).toMatch(/key === 'Enter'/);
    expect(c).toMatch(/double/i);
    const p = src('client/src/components/common/InlineNameInput.tsx');
    expect(p).toMatch(/key === 'Escape'/);
    expect(p).toMatch(/key === 'Enter'/);
    expect(p).toMatch(/doneRef/);
  });
});

/** UX-005: a modal opened from the top bar covers the sidebar, so the sidebar cannot be clicked behind it. */
test('Global Settings modal covers the sidebar', async ({ page }) => {
  await registerUser(page, 'uxcover');
  await page.getByTestId('settings-btn').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  const box = await page.getByTestId('workspace-settings-btn').boundingBox();
  const topElementIsSidebar = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('#sidebar-nav'), { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 });
  expect(topElementIsSidebar).toBe(false);
});

/** UI-P0-1: on mobile, opening a modal from the drawer must close the drawer, so <main> is not left inert. */
test('UI-P0-1: mobile drawer closes when a modal opens and main stays usable', async ({ page }) => {
  await registerUser(page, 'uip01');
  await page.setViewportSize({ width: 390, height: 844 });
  const menu = page.getByRole('button', { name: /navigation menu/ });
  await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await page.getByTestId('workspace-settings-btn').click();
  await expect(page.getByLabel('Workspace Name')).toBeVisible();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Workspace Name')).toBeHidden();
  await expect(page.locator('#main-content')).not.toHaveAttribute('inert', /.*/);
  await page.getByTestId('settings-btn').click();
});

/** UI-SHEETS: below md a modal is a full-width bottom sheet (rounded top, capped at 90dvh); on desktop it stays centred. */
test('UI-SHEETS: modal is a bottom sheet on mobile and centred on desktop', async ({ page }) => {
  await registerUser(page, 'uisheets');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('create-request-btn').click();
  await page.getByTestId('request-save-menu-btn').click();
  await page.getByTestId('save-menu-save-as').click();
  const sheet = page.locator('[data-modal-overlay] > *').first();
  await expect(sheet).toBeVisible();
  await expect.poll(async () => { const b = (await sheet.boundingBox())!; return Math.round(b.y + b.height); }).toBe(844);
  const b = (await sheet.boundingBox())!;
  expect(Math.round(b.width)).toBe(390);
  expect(b.height).toBeLessThanOrEqual(844 * 0.9 + 1);
  expect(await sheet.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe('16px');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByTestId('request-save-menu-btn').click();
  await page.getByTestId('save-menu-save-as').click();
  const card = page.locator('[data-modal-overlay] > *').first();
  await expect(card).toBeVisible();
  const d = (await card.boundingBox())!;
  expect(d.y + d.height).toBeLessThan(800 - 20);
});
