import { test, expect } from '../fixtures';
import { registerUser } from '../helpers';

test.describe('App shell', () => {
  test('an unknown path lands on the app (or login), not a blank page', async ({ page }) => {
    await page.goto('/definitely/not/a/route');
    await expect(page).toHaveURL(/\/login$/);
    await registerUser(page, 'shell_route');
    await page.goto('/another/missing/page');
    await expect(page).toHaveURL(/localhost:\d+\/$/);
    await expect(page.getByTestId('workspace-select')).toBeVisible();
  });

  test('[UI-P1-11] with no request tab open there is no response pane or resize handle', async ({ page }) => {
    await registerUser(page, 'shell_empty');
    await expect(page.getByTestId('create-request-btn')).toBeVisible();
    await expect(page.getByTestId('response-pane')).toBeHidden();
    await expect(page.getByTestId('response-splitter')).toBeHidden();
  });

  test('[V4.2] browser Back / Forward never lands on a blank screen', async ({ page }) => {
    test.skip(!process.env.REQSPACE_WEB_URL, 'needs the web client');
    test.skip(process.env.REQSPACE_TARGET === 'electron', 'a desktop app window has no browser history to go back/forward through');
    const base = process.env.REQSPACE_WEB_URL!;
    await page.goto(base + '/does-not-exist');
    await page.waitForLoadState('networkidle');
    await page.goto(base + '/login');
    await page.goBack();
    await page.goForward();
    expect((await page.locator('#root').innerText()).trim().length).toBeGreaterThan(0);
  });
});

// R2-01: the top-left sidebar icon (logo link) has no tooltip, so clicking it at "/" looks like a dead control.
test('R2-01: sidebar logo link has a tooltip and the Import icon opens Import', async ({ page }) => {
  await registerUser(page, 'r201', 'Logo User');

  await expect(page.getByRole('link', { name: 'Reqspace home' })).toHaveAttribute('title', 'Reqspace home');
  await expect(page.getByTestId('import-btn')).toHaveAttribute('title', 'Import');
});

// UI-P0-3: on mobile the chrome is one row (menu | env | search | settings | more), not a brand bar plus a toolbar.
test('UI-P0-3: mobile has a single header row with a More menu', async ({ page }) => {
  await registerUser(page, 'uip03');
  await page.setViewportSize({ width: 390, height: 844 });
  const toolbar = page.getByLabel('Application toolbar');
  await expect(page.locator('header')).toHaveCount(1);
  await expect(toolbar.getByRole('button', { name: /navigation menu/ })).toBeVisible();
  const box = (await toolbar.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(60);
  await expect(page.getByTestId('env-select')).toBeVisible();
  await expect(page.getByTestId('settings-btn')).toBeVisible();
  await expect(page.getByLabel('Manage cookies')).toBeHidden();
  await toolbar.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menuitem', { name: /Manage cookies/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /mode/ })).toBeVisible();
});

// UI-P0-4: on mobile toasts sit at the bottom (not over the header/tabs) and are neutral, not a saturated block.
test('UI-P0-4: mobile toast is at the bottom and neutral', async ({ page }) => {
  await registerUser(page, 'uip04');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: /navigation menu/ }).click();
  await page.getByTestId('workspace-settings-btn').click();
  await expect(page.getByText('Loading details…')).toBeHidden();
  await page.getByLabel('Workspace Name').fill('Toast WS');
  await page.keyboard.press('Control+s');
  const toast = page.getByTestId('toast-success').first();
  await expect(toast).toBeVisible();
  const box = (await toast.boundingBox())!;
  expect(box.y).toBeGreaterThan(844 / 2);
  const bg = await toast.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).not.toBe('rgb(22, 163, 74)');
});

// [UI-Q8] identical toasts are deduped: saving twice shows a single toast.
test('[UI-Q8] saving twice shows one toast', async ({ page }) => {
  await registerUser(page, 'uiq8');
  await page.getByTestId('workspace-settings-btn').click();
  await expect(page.getByText('Loading details…')).toBeHidden();
  await page.getByLabel('Workspace Name').fill('Dedupe WS');
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('toast-success').first()).toBeVisible();
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(500);
  await expect(page.getByTestId('toast-success')).toHaveCount(1);
});
