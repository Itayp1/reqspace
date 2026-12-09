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

  test('[UI-P1-4] sidebar tab strip never overflows and the tree starts high (1280 and 1440)', async ({ page }) => {
    await registerUser(page, 'shell_tabs');
    await page.getByTestId('new-collection-btn').click();
    await page.getByTestId('prompt-input').fill('Top Col');
    await page.getByTestId('prompt-input').press('Enter');
    for (const w of [1280, 1440]) {
      await page.setViewportSize({ width: w, height: 800 });
      for (const tab of ['tab-history', 'tab-environments', 'tab-collections']) {
        await page.getByTestId(tab).click();
        const fits = await page.getByRole('tablist', { name: 'Sidebar panels' }).evaluate((el) => el.scrollWidth <= el.clientWidth);
        expect(fits, `${tab} at ${w}`).toBe(true);
      }
    }
    expect((await page.getByTestId('node-Top Col').boundingBox())!.y).toBeLessThanOrEqual(190);
  });

  test('[UI-P1-11] with no request tab open there is no response pane or resize handle', async ({ page }) => {
    await registerUser(page, 'shell_empty');
    await expect(page.getByTestId('create-request-btn')).toBeVisible();
    // [UI-F07] the empty state is a launchpad: summary, Import, shortcut hints
    await expect(page.getByTestId('launchpad-summary')).toContainText('0 collections');
    // A real middle dot, not the escape text (QA found a literal backslash-u00b7 on screen).
    await expect(page.getByTestId('launchpad-summary')).not.toContainText('u00b7');
    await expect(page.getByTestId('launchpad-summary')).toContainText('0 collections ·');
    await expect(page.getByTestId('launchpad-shortcuts')).toContainText(/Send.*Save.*Search/);
    await page.getByTestId('launchpad-import-btn').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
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

  await expect(page.getByRole('link', { name: 'reqSpace home' })).toHaveAttribute('title', 'reqSpace home');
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
  // [UI-S2] while the sheet is open the toast sits at the top, clear of its buttons
  expect((await toast.boundingBox())!.y).toBeLessThan(844 / 2);
  await page.getByRole('dialog').getByRole('button', { name: /close/i }).first().click();
  await expect(page.getByRole('dialog')).toBeHidden();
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

// QA-Q7: on mobile the Save button keeps its text label and the drawer is min(88vw, 360px) wide.
test('QA-Q7: mobile Save keeps its label and the drawer is 88vw wide', async ({ page }) => {
  await registerUser(page, 'qaq7');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('create-request-btn').click();
  await expect(page.getByTestId('request-save-btn')).toHaveText('Save');
  await page.getByRole('button', { name: /navigation menu/ }).click();
  await expect.poll(async () => Math.round((await page.locator('#sidebar-nav').boundingBox())!.width)).toBe(Math.round(390 * 0.88));
});

// UI-SEND-WRAP: at 390px Send stays on the same row as Save (cookie/code/load-test move into a "more" menu).
test('UI-SEND-WRAP: mobile Send and Save share one row', async ({ page }) => {
  await registerUser(page, 'uisendwrap');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('create-request-btn').click();
  const send = (await page.getByTestId('request-send-btn').boundingBox())!;
  const save = (await page.getByTestId('request-save-btn').boundingBox())!;
  expect(Math.abs(send.y - save.y)).toBeLessThan(4);
  expect(send.x + send.width).toBeLessThanOrEqual(390);
  await page.getByTestId('url-more-btn').click();
  await expect(page.getByTestId('url-more-codegen')).toBeVisible();
  await expect(page.getByTestId('url-more-load-test')).toBeVisible();
  await expect(page.getByTestId('url-more-cookies')).toBeVisible();
});

// UI-SEND-WRAP: the "more" menu is keyboard-operable (focus first item, arrows, Esc returns to the trigger).
test('UI-SEND-WRAP: mobile more menu works from the keyboard', async ({ page }) => {
  await registerUser(page, 'uimorekb');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('create-request-btn').click();
  const more = page.getByTestId('url-more-btn');
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('url-more-cookies')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('url-more-codegen')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('url-more-codegen')).toHaveCount(0);
});

// UI-P1-3: the URL bar action group uses the shared ghost IconButtons (no peach load-test fill, no per-button border).
test('UI-P1-3: URL bar action buttons are uniform ghost icon buttons', async ({ page }) => {
  await registerUser(page, 'uip13');
  await page.getByTestId('create-request-btn').click();
  for (const loc of [page.getByTestId('load-test-open-btn'), page.getByTestId('codegen-btn'), page.locator('button[title="Manage Cookies"]')]) {
    await expect(loc).toBeVisible();
    const st = await loc.evaluate((el) => { const c = getComputedStyle(el); return { bg: c.backgroundColor, bw: c.borderTopWidth, h: c.height }; });
    expect(st.bg).toBe('rgba(0, 0, 0, 0)');
    expect(st.bw).toBe('0px');
    expect(st.h).toBe('32px');
  }
});

// UI-P1-8: status colours come from the semantic tokens, never raw red/green/amber/blue palette classes.
const rawStatusClasses = (page: import('@playwright/test').Page) => page.evaluate(() =>
  [...document.querySelectorAll('[class]')]
    .filter((el) => /(^|\s)(?:[a-z-]+:)*(?:text|bg|border|ring|divide)-(?:red|green|amber|orange|blue|yellow|emerald)-\d/.test(el.getAttribute('class') || ''))
    .map((el) => el.getAttribute('data-testid') || el.tagName));
test('UI-P1-8: request, layout and history screens use semantic status tokens', async ({ page }) => {
  await registerUser(page, 'uip18');
  await page.getByTestId('create-request-btn').click();
  expect(await rawStatusClasses(page)).toEqual([]);
  await page.getByTestId('load-test-open-btn').click();
  expect(await rawStatusClasses(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await page.getByTestId('workspace-settings-btn').click();
  await expect(page.getByLabel('Workspace Name')).toBeVisible();
  expect(await rawStatusClasses(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await page.getByTestId('settings-btn').click();
  await expect(page.getByTestId('global-settings-close-btn')).toBeVisible();
  expect(await rawStatusClasses(page)).toEqual([]);
});
