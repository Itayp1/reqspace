import { test, expect, type Locator, type Page } from '../fixtures';
import { registerUser, openNewWorkspace, treeNode, activeWorkspaceId, expandNode } from '../helpers';
import { mockServer, scene } from '../scene';
import fs from 'fs';
import path from 'path';

test.describe('App shell', () => {
  test('an unknown path lands on the app (or login), not a blank page', async ({ page }) => {
    await page.goto('/definitely/not/a/route');
    await expect(page).toHaveURL(/\/login$/);
    await registerUser(page, 'shell_route');
    await page.goto('/another/missing/page');
    await expect(page).toHaveURL(/localhost:\d+\/$/);
    await expect(page.getByTestId('workspace-select')).toBeVisible();
  });

  test('[UX-A13] a long Hebrew user name keeps its direction and does not push Admin and Log out off the sidebar', async ({ page }) => {
    await registerUser(page, 'shell_rtl');
    await page.route('**/api/auth/me', async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      (body.user ?? body).name = 'ישראל ישראלי בן אברהם הכהן מתל אביב יפו';
      await route.fulfill({ response: res, json: body });
    });
    await page.reload();
    const name = page.getByTestId('me-name');
    await expect(name).toHaveAttribute('dir', 'auto');
    expect(await name.evaluate((el) => getComputedStyle(el).direction)).toBe('rtl');
    expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    const side = (await page.getByTestId('sidebar').boundingBox())!;
    const out = (await page.getByTestId('logout-btn').boundingBox())!;
    expect(out.x + out.width).toBeLessThanOrEqual(side.x + side.width);
  });

  test('[UX-A14] the tree menu and the tab close are at least 24 px with a mouse and 44 px with a finger', async ({ page, browser }) => {
    await registerUser(page, 'shell_hit');
    await page.getByTestId('new-collection-btn').click();
    await page.getByTestId('prompt-input').fill('Hit Col');
    await page.getByTestId('prompt-input').press('Enter');
    const menu = page.getByRole('button', { name: 'Actions for Hit Col' });
    await expect(menu).toBeAttached();
    const mouse = (await menu.boundingBox())!;
    expect(Math.min(mouse.width, mouse.height)).toBeGreaterThanOrEqual(24);

    const touch = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true, storageState: await page.context().storageState() });
    const phone = await touch.newPage();
    await phone.goto(page.url());
    await phone.getByRole('button', { name: 'Open navigation menu' }).click();
    const finger = phone.getByRole('button', { name: 'Actions for Hit Col' });
    await expect(finger).toBeInViewport();
    const box = (await finger.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    await touch.close();
  });

  test('[UX6-5] at 900 px the sidebar is an overlay opened by Show sidebar; at 1280 px it stays inline', async ({ page }) => {
    await registerUser(page, 'shell_narrow');
    await page.getByTestId('new-collection-btn').click();
    await page.getByTestId('prompt-input').fill('Narrow Col');
    await page.getByTestId('prompt-input').press('Enter');
    await page.setViewportSize({ width: 900, height: 800 });
    await expect(page.getByTestId('app')).toHaveClass(/narrow/);
    await expect(page.getByTestId('sidebar-open')).toBeVisible();
    await expect(page.getByTestId('sidebar')).not.toBeInViewport();
    await page.getByTestId('sidebar-open').click();
    await expect(page.getByTestId('app')).toHaveClass(/drawer/);
    await expect(page.getByTestId('sidebar')).toBeInViewport();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.getByTestId('app')).not.toHaveClass(/narrow/);
    await expect(page.getByTestId('sidebar-open')).toBeHidden();
    await expect(page.getByTestId('sidebar')).toBeInViewport();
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
    await expect(page.getByTestId('splitter')).toBeHidden();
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
  await expect(page.getByLabel('Cookies', { exact: true })).toBeHidden();
  await toolbar.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menuitem', { name: /Cookies/ })).toBeVisible();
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
  for (const loc of [page.getByTestId('load-test-open-btn'), page.getByTestId('gen-code')]) {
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

test.describe("keyboard-and-modals", () => {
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
  await expect(page.getByText('Personal variables saved')).toBeVisible();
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
  await openNewWorkspace(page);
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

  test('[V3.4] Menu closes on Escape, outside click and scroll, and clamps to the viewport', async () => {
    const s = src('client/src/components/common/Menu.tsx');
    expect(s).toMatch(/'Escape'/);
    expect(s).toMatch(/mousedown|click/);
    expect(s).toMatch(/scroll/);
    expect(s).toMatch(/innerWidth|innerHeight/);
  });

  test('[V3.5] Confirm modal and inline name field: Enter confirms, Escape cancels, double submit is blocked', async () => {
    const c = src('client/src/components/common/ConfirmModal.tsx');
    expect(c).toMatch(/useEscape\(onCancel\)/);
    expect(c).toMatch(/key === 'Enter'/);
    expect(c).toMatch(/double/i);
    const p = src('client/src/components/common/InlineNameInput.tsx');
    expect(p).toMatch(/key === 'Escape'/);
    expect(p).toMatch(/key === 'Enter'/);
    expect(p).toMatch(/doneRef/);
  });
});

/** UX-005: a modal opened from the top bar covers the sidebar, so the sidebar cannot be clicked behind it. */
test('Global settings modal covers the sidebar', async ({ page }) => {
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

/** UX-A1: a dialog takes focus and keeps Tab inside it; the page behind cannot be reached. */
test('[UX-A1] dialogs take focus, keep Tab inside, and give focus back', async ({ page }) => {
  await registerUser(page, 'a1trap');
  await page.getByTestId('create-request-btn').click();
  await page.getByTestId('gen-code').click();
  const dialog = page.getByTestId('codegen-dialog');
  await expect(dialog).toBeVisible();
  const inside = () => dialog.evaluate((el) => el.contains(document.activeElement));
  await expect.poll(inside).toBe(true);
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press(key);
      expect(await inside(), `${key} #${i + 1}`).toBe(true);
    }
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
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
});

test.describe("tab-bar", () => {
/**
 * Drag `source` onto the left half of `target`, so the drop resolves to
 * "before" it.
 *
 * This spec used to flake, and the cause was in the app, not here: handleDrop
 * bailed out whenever dragOverTabId was null, and dragleave nulls it the
 * moment the pointer crosses into any child of the tab. Both are fixed — the
 * drop side now comes from the drop event itself — so a plain
 * down / move / move / up is enough, and the order assertions that follow
 * auto-retry while React settles.
 */
async function dragTabOnto(page: Page, source: Locator, target: Locator) {
  // HTML5 drag-and-drop (draggable="true") needs the browser's drag events; raw mouse moves
  // don't reliably fire them on every runner (CI's Chromium ignored them). dragTo dispatches them.
  // Dropping near the target's left edge places the source before it.
  const box = (await target.boundingBox())!;
  await source.dragTo(target, { targetPosition: { x: 4, y: box.height / 2 } });
}

test.describe('Tab Operations', () => {
  test('Drag and drop to reorder tabs', async ({ page }) => {
    // 1. Register
    await registerUser(page, 'tabs', 'Tab User');
    
    // Create first request tab and save into a new collection
    await page.getByTestId('create-request-btn').click();
    await page.getByTestId('request-url-input').fill('https://httpbin.org/get');
    const createColBtn = page.getByTestId('new-collection-empty-btn');
    if (await createColBtn.isVisible()) {
      await createColBtn.click();
      await page.getByTestId('prompt-input').fill('Tab Collection');
      await page.getByTestId('prompt-input').press('Enter');
      await expect(page.getByTestId('node-Tab Collection')).toBeVisible();
    }
    await page.getByTestId('request-save-btn').click();
    await page.getByTestId('save-req-name-input').fill('Request 1');
    await page.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: 'Tab Collection', exact: true }).click(); // nothing is preselected (EXPLORE-R3-SAVEPICK)
    await page.getByTestId('save-req-submit-btn').click();

    // Create second request tab and save to same collection
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://httpbin.org/post');
    await page.getByTestId('request-save-btn').click();
    await page.getByTestId('save-req-name-input').fill('Request 2');
    await page.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: 'Tab Collection', exact: true }).click(); // nothing is preselected (EXPLORE-R3-SAVEPICK)
    await page.getByTestId('save-req-submit-btn').click();

    // Close all tabs
    let tabs = page.locator('[data-testid^="tab-"]:not([role="tab"])');
    while(await tabs.count() > 0) {
      await tabs.nth(0).hover();
      await tabs.nth(0).getByTestId('close-tab-btn').click();
      await page.waitForTimeout(200); // Wait for animation or state update
    }

    // Open them from sidebar
    // Click the collection folder if it's closed? Actually saving might leave it open, but let's click the requests
    if (await page.getByTestId('node-Request 1').isHidden()) {
      await page.getByTestId('node-Tab Collection').click();
    }
    await expect(page.getByTestId('node-Request 1')).toBeVisible();
    await page.getByTestId('node-Request 1').click();
    await page.getByTestId('node-Request 2').click();

    // Verify two tabs are open
    tabs = page.locator('[data-testid^="tab-"]:not([role="tab"])');
    await expect(tabs).toHaveCount(2);

    // Verify order
    await expect(tabs.nth(0)).toContainText('Request 1');
    await expect(tabs.nth(1)).toContainText('Request 2');

    // Drag second tab before first tab
    await dragTabOnto(page, tabs.nth(1), tabs.nth(0));

    // Verify order changed
    await expect(tabs.nth(0)).toContainText('Request 2');
    await expect(tabs.nth(1)).toContainText('Request 1');

    // TABS-LIMIT T13: the new order survives a reload.
    await page.reload();
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(0)).toContainText('Request 2');
    await expect(tabs.nth(1)).toContainText('Request 1');
  });

  test('drag-reorder only and content persistence', async ({ page }) => {
    // Register to get a clean state
    await registerUser(page, 'tabs2', 'Tab User2');
    
    // Create first request tab
    await page.getByTestId('create-request-btn').click();
    await page.getByTestId('request-url-input').fill('https://example.com/1');
    await page.getByTestId('method-select').selectOption('POST');
    
    // Create second request tab
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://example.com/2');
    await page.getByTestId('method-select').selectOption('PUT');

    // Verify two tabs are open
    const tabs = page.locator('[data-testid^="tab-"]:not([role="tab"])');
    await expect(tabs).toHaveCount(2);

    // Switch back to first tab
    await tabs.nth(0).click();

    // Verify content persisted in first tab
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://example.com/1');
    await expect(page.getByTestId('method-select')).toHaveValue('POST');
    
    // The tab should also have an unsaved indicator (isDirty)
    await expect(tabs.nth(0).locator('[title="Unsaved"]')).toBeVisible();

    // Switch to second tab
    await tabs.nth(1).click();
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://example.com/2');
    await expect(page.getByTestId('method-select')).toHaveValue('PUT');
    await expect(tabs.nth(1).locator('[title="Unsaved"]')).toBeVisible();

    // Drag second tab before first tab
    await dragTabOnto(page, tabs.nth(1), tabs.nth(0));

    // Verify order changed
    // Click tab at index 0 which should now be the "second" tab (https://example.com/2)
    await tabs.nth(0).click();
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://example.com/2');
    await expect(page.getByTestId('method-select')).toHaveValue('PUT');
    
    // Switch to the now-second tab (which was tab1, https://example.com/1)
    await tabs.nth(1).click();
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://example.com/1');
    await expect(page.getByTestId('method-select')).toHaveValue('POST');
  });
});

/**
 * Tab housekeeping. The tab context menu used to close tabs with unsaved
 * edits without asking; it now confirms first, like the x button.
 */
test.describe('Tab close and context menu', () => {
  test.beforeEach(async ({ page }) => {
    await registerUser(page, 'tabs_hist');
  });

  async function openTabs(page: import('@playwright/test').Page, urls: string[]) {
    for (const url of urls) {
      await page.getByTestId('new-tab-btn').click();
      await page.getByTestId('request-url-input').fill(url);
    }
    // The url edits make every one of these tabs dirty; that's what the
    // confirmations below are about. Mark them clean by reading their count.
    await expect(page.locator('[data-testid^="tab-"]').filter({ has: page.getByTestId('close-tab-btn') })).toHaveCount(urls.length);
  }

  const tabs = (page: import('@playwright/test').Page) =>
    page.locator('[data-testid^="tab-"]').filter({ has: page.getByTestId('close-tab-btn') });

  test('closing a dirty tab asks first; Cancel keeps it, confirming closes it', async ({ page }) => {
    await openTabs(page, ['https://one.example.test']);
    await tabs(page).first().getByTestId('close-tab-btn').click();
    await expect(page.getByRole('heading', { name: 'Unsaved changes' })).toBeVisible();
    await page.getByTestId('confirm-cancel-btn').click();
    await expect(tabs(page)).toHaveCount(1);

    await tabs(page).first().getByTestId('close-tab-btn').click();
    await page.getByTestId('confirm-btn').click();
    await expect(tabs(page)).toHaveCount(0);
    await expect(page.getByTestId('create-request-btn')).toBeVisible();
  });

  // UI-SAVE-CLOSE: the dialog only offered to throw the changes away.
  test('[UI-SAVE-CLOSE] a dirty tab can be saved and closed; Enter saves, a new request asks where first', async ({ page }) => {
    const { colId, reqId } = await scene(page);
    const urlBox = page.getByTestId('request-url-input');
    await urlBox.fill('https://mock.test/changed');
    const tab = tabs(page).filter({ hasText: 'Req' });
    await tab.getByTestId('close-tab-btn').click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('“Req” has changes that are not saved.');
    await expect(dialog.getByTestId('confirm-btn')).toHaveText('Close without saving');
    await expect(dialog.getByTestId('confirm-save-btn')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(tab).toHaveCount(0);
    expect((await (await page.request.get(`/api/requests/${reqId}`)).json()).url).toBe('https://mock.test/changed');

    // Never saved: the Save dialog opens; cancelling it keeps the tab, saving closes it.
    await page.getByTestId('new-tab-btn').click();
    await urlBox.fill('https://mock.test/new');
    const fresh = tabs(page).filter({ hasText: 'New request' });
    await fresh.getByTestId('close-tab-btn').click();
    await dialog.getByTestId('confirm-save-btn').click();
    await page.getByRole('dialog', { name: 'Save request' }).getByRole('button', { name: 'Close' }).click();
    await expect(fresh).toHaveCount(1);
    await fresh.getByTestId('close-tab-btn').click();
    await dialog.getByTestId('confirm-save-btn').click();
    const save = page.getByRole('dialog', { name: 'Save request' });
    await save.getByTestId('save-req-name-input').fill('Saved on close');
    await save.getByRole('button', { name: 'Col', exact: true }).click();
    await save.getByTestId('save-req-submit-btn').click();
    // The tab closes only after the save lands (it is still called "New request" until then).
    await expect(fresh).toHaveCount(0);
    await expect(tabs(page).filter({ hasText: 'Saved on close' })).toHaveCount(0);
    const rows = await (await page.request.get(`/api/collections/${colId}/requests`)).json();
    expect(rows.map((r: any) => r.name)).toContain('Saved on close');
  });

  test('the tab context menu closes others / to the right / to the left, confirming unsaved ones', async ({ page }) => {
    await openTabs(page, ['https://a.example.test', 'https://b.example.test', 'https://c.example.test', 'https://d.example.test']);

    // Close All to the Right of the 2nd tab -> a, b remain.
    await tabs(page).nth(1).click({ button: 'right' });
    await page.getByTestId('tab-menu-close-right').click();
    await expect(page.getByRole('heading', { name: 'Unsaved changes' })).toBeVisible();
    await page.getByTestId('confirm-btn').click();
    await expect(tabs(page)).toHaveCount(2);

    // Close All to the Left of the 2nd tab -> only b remains.
    await tabs(page).nth(1).click({ button: 'right' });
    await page.getByTestId('tab-menu-close-left').click();
    await page.getByTestId('confirm-btn').click();
    await expect(tabs(page)).toHaveCount(1);
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://b.example.test');

    // Close Other Tabs, cancelled, keeps everything.
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://e.example.test');
    await tabs(page).first().click({ button: 'right' });
    await page.getByTestId('tab-menu-close-others').click();
    await page.getByTestId('confirm-cancel-btn').click();
    await expect(tabs(page)).toHaveCount(2);
  });

  test('[UX-1230-27] keys open, switch and close tabs; Close all tabs asks about unsaved ones', async ({ page }) => {
    await openTabs(page, ['https://a.example.test', 'https://b.example.test']);
    const url = page.getByTestId('request-url-input');
    await page.keyboard.press('Alt+PageDown');
    await expect(url).toHaveValue('https://a.example.test');
    await page.keyboard.press('Alt+PageUp');
    await expect(url).toHaveValue('https://b.example.test');
    // [UX-1230-26] A new request is ready to type its URL.
    await page.keyboard.press('Alt+Shift+N');
    await expect(tabs(page)).toHaveCount(3);
    await expect(url).toBeFocused();
    await page.keyboard.press('Alt+Shift+W');
    await expect(tabs(page)).toHaveCount(2);

    await tabs(page).first().click({ button: 'right' });
    await page.getByTestId('tab-menu-close-all').click();
    await page.getByTestId('confirm-cancel-btn').click();
    await expect(tabs(page)).toHaveCount(2);
    await tabs(page).first().click({ button: 'right' });
    await page.getByTestId('tab-menu-close-all').click();
    await page.getByTestId('confirm-btn').click();
    await expect(tabs(page)).toHaveCount(0);
  });
});

/**
 * TABS-LIMIT (docs/plans/tabs-reorder-limit-spec.md): move tabs by drag, keys and menu; the strip
 * overflows with arrows and a tab list; at most N open tabs (default 20) behind one gate and a dialog.
 */
test.describe('Tab reorder and limit', () => {
  const strip = (page: Page) => page.getByRole('tablist', { name: 'Open tabs' });
  const barTabs = (page: Page) => strip(page).getByRole('tab');
  const dialog = (page: Page) => page.getByTestId('tab-limit-dialog');
  const names = async (page: Page) => (await barTabs(page).allInnerTexts()).map(t => t.replace(/^(GET|POST|PUT|PATCH|DELETE|WS)\s*/, '').trim());

  async function newTabs(page: Page, n: number) {
    const start = await barTabs(page).count();
    for (let i = 0; i < n; i++) await page.getByTestId('new-tab-btn').click();
    await expect(barTabs(page)).toHaveCount(start + n);
  }

  /** A collection "TabCol" with the named requests, created through the API; the tree is shown. */
  async function seedRequests(page: Page, prefix: string, reqNames: string[]) {
    await registerUser(page, prefix);
    const wsId = await activeWorkspaceId(page);
    const col = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'TabCol' } })).json();
    const colId = col.id ?? col._id;
    const ids: Record<string, string> = {};
    for (const name of reqNames) {
      const r = await page.request.post(`/api/collections/${colId}/requests`, { data: { name, method: 'GET', url: `https://mock.test/${encodeURIComponent(name)}` } });
      expect(r.ok()).toBeTruthy();
      ids[name] = (await r.json())._id;
    }
    await page.reload();
    await treeNode(page, 'TabCol').click();
    await expect(treeNode(page, reqNames[0])).toBeVisible();
    return { wsId, colId, ids };
  }

  async function openFromTree(page: Page, reqNames: string[]) {
    for (const n of reqNames) {
      await treeNode(page, n).click();
      await expect(barTabs(page).filter({ hasText: n })).toHaveCount(1);
    }
  }

  async function setTabLimit(page: Page, n: number) {
    await page.getByTestId('settings-btn').click();
    await page.getByTestId('max-open-tabs-input').fill(String(n));
    await expect(page.getByTestId('max-open-tabs-input')).toHaveValue(String(n));
  }
  const closeSettings = (page: Page) => page.getByTestId('global-settings-close-btn').click();

  /** Makes the tab at `index` dirty (selects it and edits its URL). */
  async function dirty(page: Page, index: number) {
    await barTabs(page).nth(index).click();
    await page.getByTestId('request-url-input').fill(`https://dirty.example.test/${index}`);
    await expect(barTabs(page).nth(index).locator('xpath=..').getByTestId('dirty-indicator')).toBeVisible();
  }

  /** TABS-AUTOCLOSE: the limit dialog only shows when no other tab can be closed quietly, so make every tab dirty. */
  async function dirtyAll(page: Page) {
    const n = await barTabs(page).count();
    for (let i = 0; i < n; i++) await dirty(page, i);
  }

  test('T1 drag shows a single drop line and drops after the last tab on the empty area', async ({ page }) => {
    await seedRequests(page, 'tabs_t1', ['One', 'Two', 'Three']);
    await openFromTree(page, ['One', 'Two', 'Three']);
    const first = barTabs(page).first().locator('xpath=..');
    await expect(first).toHaveCSS('cursor', 'grab');
    const box = (await strip(page).boundingBox())!;
    const last = (await barTabs(page).last().boundingBox())!;
    // Drop on the empty part of the bar, right of the last tab.
    await first.dragTo(strip(page), { targetPosition: { x: Math.min(box.width - 4, last.x - box.x + last.width + 40), y: box.height / 2 } });
    await expect.poll(() => names(page)).toEqual(['Two', 'Three', 'One']);
  });

  test('T2 dragging near the strip edge auto-scrolls', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await seedRequests(page, 'tabs_t2', ['First']);
    await openFromTree(page, ['First']);
    await newTabs(page, 14);
    await strip(page).evaluate((el) => { el.scrollLeft = 0; });
    // Tabs fully in view before the drag: the drop must land past them.
    const inView = await strip(page).evaluate((el) => { const r = el.getBoundingClientRect(); return [...el.querySelectorAll('[data-tab-id]')].filter((t) => t.getBoundingClientRect().right <= r.right).length; });
    const src = (await barTabs(page).first().boundingBox())!;
    const sb = (await strip(page).boundingBox())!;
    await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
    await page.mouse.down();
    await page.mouse.move(src.x + src.width / 2 + 30, src.y + src.height / 2, { steps: 5 });
    await page.mouse.move(sb.x + sb.width - 6, src.y + src.height / 2, { steps: 10 });
    for (let i = 0; i < 3; i++) { await page.mouse.move(sb.x + sb.width - 6 - (i % 2), src.y + src.height / 2); await page.waitForTimeout(100); }
    // Release while the strip is still scrolling: the element under the still pointer changes between drag updates,
    // so Chromium answers with dragenter instead of dragover and the drop is only accepted if dragenter is too.
    const sc = await strip(page).evaluate((el) => ({ left: el.scrollLeft, max: el.scrollWidth - el.clientWidth }));
    expect(sc.left).toBeGreaterThan(0);
    expect(sc.left).toBeLessThan(sc.max);
    await page.mouse.up();
    await expect.poll(async () => (await names(page)).indexOf('First')).toBeGreaterThan(inView - 1);
  });

  test('T2b leaving the bar mid-drag stops the auto-scroll and hides the drop line', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await seedRequests(page, 'tabs_t2b', ['First']);
    await openFromTree(page, ['First']);
    await newTabs(page, 14);
    await strip(page).evaluate((el) => { el.scrollLeft = 0; });
    const src = (await barTabs(page).first().boundingBox())!;
    const sb = (await strip(page).boundingBox())!;
    const url = (await page.getByTestId('request-url-input').boundingBox())!;
    await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
    await page.mouse.down();
    await page.mouse.move(src.x + src.width / 2 + 30, src.y + src.height / 2, { steps: 5 });
    await page.mouse.move(sb.x + sb.width - 6, src.y + src.height / 2, { steps: 10 });
    await page.mouse.move(sb.x + sb.width - 7, src.y + src.height / 2);
    await expect.poll(() => strip(page).evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    // Straight down onto the URL field, same x: out of the bar.
    await page.mouse.move(sb.x + sb.width - 6, url.y + url.height / 2, { steps: 5 });
    await expect(page.getByTestId('tabs-drop-line')).toHaveCount(0);
    const left = await strip(page).evaluate((el) => el.scrollLeft);
    await page.waitForTimeout(500);
    expect(await strip(page).evaluate((el) => el.scrollLeft)).toBe(left);
    await page.mouse.up();
  });

  test('T2c a tab closed while it is dragged ends the drag', async ({ page }) => {
    await seedRequests(page, 'tabs_t2c', ['One', 'Two', 'Three']);
    await openFromTree(page, ['One', 'Two', 'Three']);
    const src = (await barTabs(page).first().boundingBox())!;
    await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
    await page.mouse.down();
    await page.mouse.move(src.x + src.width / 2 + 60, src.y + src.height / 2, { steps: 5 });
    await expect(page.getByTestId('tabs-drop-line')).toHaveCount(1);
    // Closed from elsewhere mid-drag (as when another client deletes its request); a script click stands in.
    await barTabs(page).first().locator('xpath=..').getByTestId('close-tab-btn').evaluate((b: HTMLElement) => b.click());
    await expect(barTabs(page)).toHaveCount(2);
    await expect(page.getByTestId('tabs-drop-line')).toHaveCount(0);
    await expect(barTabs(page).first().locator('xpath=..')).toHaveCSS('cursor', 'grab');
    await page.mouse.up();
  });

  test('T2d on an overflowing strip, a drop on + goes to the end', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await seedRequests(page, 'tabs_t2d', ['First']);
    await openFromTree(page, ['First']);
    await newTabs(page, 14);
    await strip(page).evaluate((el) => { el.scrollLeft = 0; });
    const src = (await barTabs(page).first().boundingBox())!;
    const plus = (await page.getByTestId('new-tab-btn').boundingBox())!;
    await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
    await page.mouse.down();
    await page.mouse.move(src.x + src.width / 2 + 30, src.y + src.height / 2, { steps: 5 });
    await page.mouse.move(plus.x + plus.width / 2, plus.y + plus.height / 2, { steps: 3 });
    await page.mouse.up();
    await expect.poll(async () => (await names(page)).indexOf('First')).toBe(14);
  });

  test('T3 keyboard: tablist roles, roving focus, Enter, Delete', async ({ page }) => {
    await registerUser(page, 'tabs_t3');
    await newTabs(page, 3);
    await dirty(page, 1);
    await barTabs(page).nth(0).click();
    await expect(barTabs(page).nth(0)).toHaveAttribute('aria-selected', 'true');
    // One Tab stop: only the active tab is focusable.
    await expect(barTabs(page).nth(0)).toHaveAttribute('tabindex', '0');
    await expect(barTabs(page).nth(1)).toHaveAttribute('tabindex', '-1');
    await expect(barTabs(page).nth(2)).toHaveAttribute('tabindex', '-1');
    await barTabs(page).nth(0).focus();
    await page.keyboard.press('ArrowRight');
    await expect(barTabs(page).nth(1)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(barTabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://dirty.example.test/1');
    await page.keyboard.press('End');
    await expect(barTabs(page).nth(2)).toBeFocused();
    await page.keyboard.press('Home');
    await expect(barTabs(page).nth(0)).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(barTabs(page).nth(2)).toBeFocused();
    // Delete on the dirty tab asks first.
    await barTabs(page).nth(1).focus();
    await page.keyboard.press('Delete');
    await expect(page.getByRole('heading', { name: 'Unsaved changes' })).toBeVisible();
    await page.getByTestId('confirm-cancel-btn').click();
    await expect(barTabs(page)).toHaveCount(3);
    await barTabs(page).nth(2).focus();
    await page.keyboard.press('Delete');
    await expect(barTabs(page)).toHaveCount(2);
  });

  test('T4 Alt+Shift+PageUp/PageDown move the active tab and stop at the edges', async ({ page }) => {
    await seedRequests(page, 'tabs_t4', ['A1', 'B2', 'C3']);
    await openFromTree(page, ['A1', 'B2', 'C3']);
    await page.getByTestId('request-url-input').click();
    await page.keyboard.press('Alt+Shift+PageUp');
    await expect.poll(() => names(page)).toEqual(['A1', 'C3', 'B2']);
    await page.keyboard.press('Alt+Shift+PageUp');
    await expect.poll(() => names(page)).toEqual(['C3', 'A1', 'B2']);
    await expect(page.getByTestId('tabs-live')).toHaveText('Moved “C3” to position 1 of 3');
    await page.keyboard.press('Alt+Shift+PageUp');
    await expect.poll(() => names(page)).toEqual(['C3', 'A1', 'B2']);
    await page.keyboard.press('Alt+Shift+PageDown');
    await expect.poll(() => names(page)).toEqual(['A1', 'C3', 'B2']);
    await page.reload();
    await expect.poll(() => names(page)).toEqual(['A1', 'C3', 'B2']);
  });

  test('T5 context menu Move Left/Right/Start/End and their disabled state', async ({ page }) => {
    await seedRequests(page, 'tabs_t5', ['A1', 'B2', 'C3']);
    await openFromTree(page, ['A1', 'B2', 'C3']);
    await barTabs(page).first().click({ button: 'right' });
    await expect(page.getByTestId('tab-menu-move-left')).toBeDisabled();
    await expect(page.getByTestId('tab-menu-move-start')).toBeDisabled();
    await expect(page.getByTestId('tab-menu-move-right')).toBeEnabled();
    await expect(page.getByTestId('tab-menu-close-left')).toBeDisabled();
    await page.getByTestId('tab-menu-move-end').click();
    await expect.poll(() => names(page)).toEqual(['B2', 'C3', 'A1']);
    await barTabs(page).last().click({ button: 'right' });
    await expect(page.getByTestId('tab-menu-move-right')).toBeDisabled();
    await expect(page.getByTestId('tab-menu-move-end')).toBeDisabled();
    await page.getByTestId('tab-menu-move-left').click();
    await expect.poll(() => names(page)).toEqual(['B2', 'A1', 'C3']);
    await barTabs(page).nth(1).click({ button: 'right' });
    await page.getByTestId('tab-menu-move-start').click();
    await expect.poll(() => names(page)).toEqual(['A1', 'B2', 'C3']);
    await barTabs(page).first().click({ button: 'right' });
    await page.getByTestId('tab-menu-move-right').click();
    await expect.poll(() => names(page)).toEqual(['B2', 'A1', 'C3']);
  });

  test('T6 + and Connection stay visible when tabs overflow; arrows scroll', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await registerUser(page, 'tabs_t6');
    await expect(page.getByTestId('tabs-scroll-right')).toBeHidden();
    await setTabLimit(page, 30);
    await closeSettings(page);
    await newTabs(page, 25);
    await expect(page.getByTestId('new-tab-btn')).toBeInViewport();
    await expect(page.getByTestId('new-connection-btn')).toBeInViewport();
    await expect(page.getByTestId('open-tabs-btn')).toBeInViewport();
    await strip(page).evaluate((el) => { el.scrollLeft = 0; });
    await expect(page.getByTestId('tabs-scroll-left')).toBeDisabled();
    await expect(page.getByTestId('tabs-scroll-right')).toBeEnabled();
    await page.getByTestId('tabs-scroll-right').click();
    await expect.poll(() => strip(page).evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  });

  // UI-TAB-REVEAL: the active tab ended up under the arrow button or fade at the edge.
  test('[UI-TAB-REVEAL] a newly opened tab is fully visible, clear of the strip edge', async ({ page }) => {
    await registerUser(page, 'reveal');
    for (let i = 0; i < 9; i++) await page.getByTestId('new-tab-btn').click();
    const active = strip(page).locator('[data-tab-id]', { has: page.locator('[aria-selected="true"]') });
    await expect.poll(async () => {
      const s = (await strip(page).boundingBox())!;
      const t = (await active.boundingBox())!;
      return t.x >= s.x - 0.5 && t.x + t.width <= s.x + s.width + 0.5;
    }).toBe(true);
  });

  test('T7 tab list filters, selects and shows the count', async ({ page }) => {
    await seedRequests(page, 'tabs_t7', ['Get user']);
    await newTabs(page, 18);
    await openFromTree(page, ['Get user']);
    await barTabs(page).first().click();
    const btn = page.getByTestId('open-tabs-btn');
    await expect(btn.getByTestId('open-tabs-count')).toHaveText('19 of 20');
    await expect(btn.getByTestId('open-tabs-count')).toHaveClass(/text-warning/);
    await btn.click();
    await expect(page.getByTestId('open-tabs-row')).toHaveCount(19);
    await expect(page.getByTestId('open-tabs-filter')).toBeFocused();
    await page.getByTestId('open-tabs-filter').fill('Get');
    await expect(page.getByTestId('open-tabs-row')).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('open-tabs-popover')).toBeHidden();
    await expect(barTabs(page).filter({ hasText: 'Get user' })).toHaveAttribute('aria-selected', 'true');
    // A row's x closes that tab.
    await btn.click();
    await page.getByTestId('open-tabs-row').first().getByTestId('open-tabs-close').click();
    await expect(barTabs(page)).toHaveCount(18);
    await expect(btn.getByTestId('open-tabs-count')).toHaveText('18 of 20');
  });

  test('T8 TABS-AUTOCLOSE the 21st tab quietly closes the least recently used clean tab, with Reopen', async ({ page }) => {
    await registerUser(page, 'tabs_t8');
    await newTabs(page, 20);
    await expect(page.getByTestId('open-tabs-count')).toHaveText('20 of 20');
    await expect(page.getByTestId('open-tabs-count')).toHaveClass(/text-danger/);
    // Tab 0 is the oldest unused clean tab; tabs 1 and 2 have unsaved changes.
    await dirty(page, 1);
    await dirty(page, 2);
    const tabId = (i: number) => barTabs(page).nth(i).locator('xpath=..').getAttribute('data-tab-id');
    const oldest = await tabId(0);
    const next = await tabId(3);
    await page.getByTestId('new-tab-btn').click();
    await expect(dialog(page)).toBeHidden();
    await expect(page.getByText('Closed New request to stay under 20 tabs.')).toBeVisible();
    await expect(barTabs(page)).toHaveCount(20);
    await expect(barTabs(page).last()).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId(`tab-${oldest}`)).toHaveCount(0);
    await expect(page.locator('[data-testid="dirty-indicator"]')).toHaveCount(2);
    // Reopen brings it back, closing the next least recently used clean tab.
    await page.getByTestId('tab-autoclose-reopen').click();
    await expect(page.getByTestId(`tab-${oldest}`)).toHaveCount(1);
    await expect(page.getByTestId(`tab-${next}`)).toHaveCount(0);
    await expect(barTabs(page)).toHaveCount(20);
    await expect(page.locator('[data-testid="dirty-indicator"]')).toHaveCount(2);
  });

  test('T9 limit dialog never closes a dirty tab unless ticked; ticking warns', async ({ page }) => {
    await registerUser(page, 'tabs_t9');
    await newTabs(page, 20);
    await dirtyAll(page);
    await page.getByTestId('new-connection-btn').click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).toContainText('Tab limit reached');
    const dirtyRow = dialog(page).getByTestId('tab-limit-row').filter({ hasText: 'Unsaved' }).nth(3);
    await expect(dialog(page).locator('[data-testid="tab-limit-row"] input:checked')).toHaveCount(0);
    await expect(page.getByTestId('tab-limit-confirm')).toBeDisabled();
    await expect(page.getByTestId('tab-limit-warning')).toBeHidden();
    await expect(page.getByTestId('tab-limit-danger-icon')).toHaveCount(0);
    await dirtyRow.locator('input').check();
    await expect(page.getByTestId('tab-limit-warning')).toHaveText('1 selected tab has unsaved changes. They will be lost.');
    // TABS-LIMIT-DANGER: a clearly darker red than the orange primary (#c2410c), plus a warning icon.
    await expect(page.getByTestId('tab-limit-confirm')).toHaveClass(/bg-danger-strong/);
    await expect(page.getByTestId('tab-limit-confirm')).toHaveCSS('background-color', 'rgb(153, 27, 27)');
    await expect(page.getByTestId('tab-limit-confirm').getByTestId('tab-limit-danger-icon')).toBeVisible();
    await page.getByTestId('tab-limit-cancel').click();
    await expect(dialog(page)).toBeHidden();
    await expect(barTabs(page)).toHaveCount(20);
    await expect(page.locator('[data-testid="dirty-indicator"]')).toHaveCount(20);
    await expect(barTabs(page).filter({ hasText: 'New connection' })).toHaveCount(0);
  });

  test('T9b Select all ticks every tab, unsaved ones too, and is tri-state', async ({ page }) => {
    await registerUser(page, 'tabs_t9b');
    await newTabs(page, 20);
    await dirtyAll(page);
    await page.getByTestId('new-tab-btn').click();
    const all = page.getByTestId('tab-limit-select-all');
    const boxes = dialog(page).getByTestId('tab-limit-row').locator('input');
    // Every tab is unsaved: nothing is pre-ticked, the dialog says why, and Select suggested picks the least recently used.
    await expect(page.getByTestId('tab-limit-all-unsaved')).toHaveText('All open tabs have unsaved changes. Save some, or pick tabs to close: their changes will be lost.');
    await page.getByTestId('tab-limit-suggested').click();
    await expect(dialog(page).locator('[data-testid="tab-limit-row"] input:checked')).toHaveCount(1);
    await page.getByTestId('tab-limit-clear').click();
    await expect(all).not.toBeChecked();
    await expect(all).toHaveJSProperty('indeterminate', false);
    await boxes.nth(0).check();
    await expect(all).toHaveJSProperty('indeterminate', true);
    await all.click();
    await expect(all).toBeChecked();
    await expect(all).toHaveJSProperty('indeterminate', false);
    await expect(dialog(page).locator('[data-testid="tab-limit-row"] input:checked')).toHaveCount(20);
    // Unsaved tabs are among them: the same red warning and button as ticking them by hand.
    await expect(page.getByTestId('tab-limit-warning')).toHaveText('20 selected tabs have unsaved changes. They will be lost.');
    await expect(page.getByTestId('tab-limit-confirm')).toHaveClass(/bg-danger-strong/);
    await expect(page.getByTestId('tab-limit-danger-icon')).toBeVisible();
    await expect(page.getByTestId('tab-limit-confirm')).toHaveText('Close 20 tabs and open');
    // Clicking it again unticks everything: the button asks for more.
    await all.click();
    await expect(all).not.toBeChecked();
    await expect(all).toHaveJSProperty('indeterminate', false);
    await expect(dialog(page).locator('[data-testid="tab-limit-row"] input:checked')).toHaveCount(0);
    await expect(page.getByTestId('tab-limit-confirm')).toBeDisabled();
    await expect(page.getByTestId('tab-limit-confirm')).toHaveText('Select 1 more');
    await expect(page.getByTestId('tab-limit-warning')).toBeHidden();
    // Ticking one row by hand makes it indeterminate again.
    await boxes.nth(4).check();
    await expect(all).toHaveJSProperty('indeterminate', true);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    await expect(barTabs(page)).toHaveCount(20);
  });

  test('T9c TABS-LIMIT-DANGER on a 375x667 bottom sheet the list scrolls above a visible footer', async ({ page }) => {
    await registerUser(page, 'tabs_t9c');
    await newTabs(page, 20);
    await dirtyAll(page);
    await page.setViewportSize({ width: 375, height: 667 });
    await page.getByTestId('new-tab-btn').click();
    await expect(dialog(page)).toBeVisible();
    const list = page.getByTestId('tab-limit-list');
    const confirm = page.getByTestId('tab-limit-confirm');
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('tab-limit-cancel')).toBeInViewport({ ratio: 1 });
    // The list is the part that scrolls, and its last row can be scrolled fully above the footer.
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight + 10)).toBe(true);
    await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const last = (await dialog(page).getByTestId('tab-limit-row').last().boundingBox())!;
    const footer = (await confirm.locator('xpath=..').boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(footer.y + 1);
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
  });

  test('T10 every open path hits the gate; an open request is just selected', async ({ page }) => {
    await mockServer(page);
    const { wsId, ids } = await seedRequests(page, 'tabs_t10', ['Already open', 'Not open']);
    const snap = await page.request.post(`/api/requests/${ids['Already open']}/snapshots`, { data: {
      name: 'Snap one', includeSecrets: false,
      request: { method: 'GET', url: 'https://mock.test/Already%20open', headers: [] },
      response: { status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' }, body: '{"ok":true}', responseTime: 5, size: 11 },
    } });
    expect(snap.ok()).toBeTruthy();
    expect((await page.request.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'GateEnv', variables: [] } })).ok()).toBeTruthy();
    await page.reload();
    await expandNode(page, 'TabCol');
    await openFromTree(page, ['Already open']);
    // A history entry to replay.
    const saved = page.waitForResponse(r => /\/history$/.test(r.url()) && r.request().method() === 'POST');
    await page.getByTestId('request-send-btn').click();
    await saved;
    await newTabs(page, 19);
    // TABS-AUTOCLOSE: with a clean tab to spare each path would close it quietly; all unsaved, each shows the dialog.
    await dirtyAll(page);
    const gate = async () => {
      await expect(dialog(page)).toBeVisible();
      await page.getByTestId('tab-limit-cancel').click();
      await expect(dialog(page)).toBeHidden();
      await expect(barTabs(page)).toHaveCount(20);
    };
    await treeNode(page, 'Not open').click();
    await gate();
    await page.keyboard.press('Control+k');
    await page.getByPlaceholder('Search collections, folders, requests, or URLs…').fill('Not open');
    await page.getByRole('option', { name: /Not open/ }).first().click();
    await gate();
    // Scrolling the strip closes a menu, so scroll to the tab first.
    await barTabs(page).first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await barTabs(page).first().click({ button: 'right' });
    await page.getByTestId('tab-menu-duplicate').click();
    await gate();
    // A saved response opens inside the request's Saved responses tab, not as an editor tab: no limit dialog.
    await treeNode(page, 'Already open').click();
    await page.getByTestId('response-tab-saved').click();
    await page.getByTestId('snapshot-node').first().click();
    await expect(page.getByTestId('snapshot-banner')).toContainText('Snap one');
    await expect(dialog(page)).toBeHidden();
    await expect(barTabs(page)).toHaveCount(20);
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('env-node-GateEnv').click();
    await gate();
    await page.getByTestId('tab-history').click();
    await page.getByTestId('history-item').first().click();
    await gate();
    // Already open: selected, no dialog.
    await page.getByTestId('tab-collections').click();
    await treeNode(page, 'Already open').click();
    await expect(barTabs(page).filter({ hasText: 'Already open' })).toHaveAttribute('aria-selected', 'true');
    await expect(dialog(page)).toBeHidden();
    await expect(barTabs(page)).toHaveCount(20);
  });

  test('T11 import cURL at the limit: Cancel opens nothing and says so', async ({ page }) => {
    await registerUser(page, 'tabs_t11');
    await newTabs(page, 20);
    await dirtyAll(page);
    await page.getByTestId('import-btn').click();
    await page.getByTestId('import-tab-curl').click();
    await page.getByTestId('import-curl-input').fill('curl -X PUT "https://curl.example.test/items/7"');
    await page.getByTestId('import-submit').click();
    await expect(dialog(page)).toBeVisible();
    await page.getByTestId('tab-limit-cancel').click();
    await expect(page.getByText(/not opened \(tab limit\)/)).toBeVisible();
    await expect(barTabs(page)).toHaveCount(20);
    await expect(barTabs(page).filter({ hasText: 'Imported cURL' })).toHaveCount(0);
  });

  test('T12 lowering the limit closes nothing; the next open closes the excess', async ({ page }) => {
    await registerUser(page, 'tabs_t12');
    await newTabs(page, 12);
    await setTabLimit(page, 10);
    await expect(page.getByTestId('max-open-tabs-hint')).toHaveText('You have 12 tabs open. Nothing is closed now; the next tab you open closes the 3 least recently used ones.');
    await closeSettings(page);
    await expect(barTabs(page)).toHaveCount(12);
    await expect(page.getByTestId('open-tabs-count')).toHaveText('12 of 10');
    await page.getByTestId('new-tab-btn').click();
    await expect(dialog(page)).toBeHidden();
    await expect(page.getByText('Closed 3 tabs to stay under 10 tabs.')).toBeVisible();
    await expect(barTabs(page)).toHaveCount(10);
    // The limit is stored for the user.
    await page.reload();
    await expect(page.getByTestId('open-tabs-count')).toHaveText('10 of 10');
  });
});

/** UX (QA-68): the tab bar scrolls without a visible scrollbar; long tab names have a tooltip. */
test('tab bar hides its scrollbar and tabs carry a title tooltip', async ({ page }) => {
  await registerUser(page, 'uxtabs');
  await page.getByTestId('new-tab-btn').click();
  const bar = page.getByRole('tablist', { name: 'Open tabs' });
  await expect(bar).toHaveCSS('scrollbar-width', 'none');
  // TABS-LIMIT: the title has the full name and says the tab can be dragged.
  await expect(page.getByTestId('close-tab-btn').locator('xpath=..')).toHaveAttribute('title', /New request[\s\S]*Drag to reorder/);
});

test('request tab method label uses the theme method token', async ({ page }) => {
  await registerUser(page, 'tab_method_color');
  await page.getByTestId('new-tab-btn').click();
  const label = page.locator('[data-testid^="tab-"]').filter({ has: page.getByTestId('close-tab-btn') }).first().getByText('GET', { exact: true });
  const [actual, token] = await Promise.all([
    label.evaluate(el => getComputedStyle(el).color),
    page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--color-get)';
      document.body.appendChild(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    }),
  ]);
  expect(actual).toBe(token);
});

test('Escape cancels a confirm dialog and keeps the dirty tab', async ({ page }) => {
  await registerUser(page, 'esc_modals');
  // A dirty-tab close prompts a ConfirmModal; Escape cancels it and keeps the tab.
  await page.getByTestId('new-tab-btn').click();
  await page.getByTestId('request-url-input').fill('https://esc.example.test');
  await page.getByTestId('close-tab-btn').first().click();
  await expect(page.getByTestId('confirm-cancel-btn')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('confirm-cancel-btn')).toBeHidden();
  await expect(page.getByTestId('close-tab-btn')).toHaveCount(1);
});
});

test.describe("history-and-theme", () => {
/** History housekeeping and the theme toggle. */
test.describe('Tabs, history and theme', () => {
  test.beforeEach(async ({ page }) => {
    await registerUser(page, 'tabs_hist');
  });

  test('history: delete one entry, then clear all', async ({ page }) => {
    await page.route('https://hist.example.test/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
    for (const path of ['first', 'second']) {
      await page.getByTestId('new-tab-btn').click();
      await page.getByTestId('request-url-input').fill(`https://hist.example.test/${path}`);
      const saved = page.waitForResponse(r => /\/history$/.test(r.url()) && r.request().method() === 'POST');
      await page.getByTestId('request-send-btn').click();
      await saved;
    }
    await page.getByTestId('tab-history').click();
    const items = page.getByTestId('history-item');
    await expect(items).toHaveCount(2);
    // [UI-F08] path, status chip, relative time, day group header; [UX-1230-35] the full URL is in the title
    const row = items.filter({ hasText: '/first' });
    await expect(row.getByTitle('https://hist.example.test/first')).toBeVisible();
    await expect(row.getByTestId('history-status')).toHaveText('200');
    await expect(row).toContainText('just now');
    await expect(page.getByTestId('history-day')).toHaveText('Today');

    const del = page.waitForResponse(r => /\/api\/history\//.test(r.url()) && r.request().method() === 'DELETE');
    // The row's actions only show on hover.
    await items.filter({ hasText: '/first' }).hover();
    await items.filter({ hasText: '/first' }).getByTitle('Delete').click();
    await page.getByTestId('toast-info').filter({ hasText: 'Deleted' }).getByRole('button', { name: 'Close notification' }).click();
    expect((await del).status()).toBe(200);
    await expect(items).toHaveCount(1);
    await expect(items.first()).toContainText('/second');

    await page.getByTitle('Clear All').click();
    await page.getByTestId('confirm-btn').click();
    await expect(items).toHaveCount(0);
    await page.reload();
    await page.getByTestId('tab-history').click();
    await expect(page.getByTestId('history-item')).toHaveCount(0);
  });

  test('turning off "Save request History" stops logging new sends', async ({ page }) => {
    await page.route('https://nohist.example.test/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
    await page.getByTestId('tab-history').click();
    // Controlled checkbox: it only flips once the confirmation is accepted.
    await page.locator('#saveHistoryToggle').click();
    await page.getByTestId('confirm-btn').click();
    await expect(page.locator('#saveHistoryToggle')).not.toBeChecked();

    let historyPosts = 0;
    page.on('request', (r) => { if (/\/history$/.test(r.url()) && r.method() === 'POST') historyPosts++; });
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://nohist.example.test/x');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    expect(historyPosts).toBe(0);
    await expect(page.getByTestId('history-item')).toHaveCount(0);

    // Back on, so the setting doesn't leak into anything else this user does.
    await page.locator('#saveHistoryToggle').click();
    await expect(page.locator('#saveHistoryToggle')).toBeChecked();
  });

  test('[UI-P1-1] design tokens: status colours switch with the theme and focus keeps the control radius', async ({ page }) => {
    const html = page.locator('html');
    const token = (name: string) => html.evaluate((el, n) => getComputedStyle(el).getPropertyValue(n).trim(), name);
    await html.evaluate(el => el.classList.remove('dark'));
    const lightDanger = await token('--color-danger');
    expect(lightDanger).toBe('#c8190f');
    expect(await token('--radius-lg')).toBe('8px');
    await html.evaluate(el => el.classList.add('dark'));
    expect(await token('--color-danger')).toBe('#f85149');
    expect(await token('--color-surface-raised')).not.toBe(await html.evaluate(el => { el.classList.remove('dark'); return getComputedStyle(el).getPropertyValue('--color-surface-raised').trim(); }));
    // a focused rounded control keeps its own radius (no global border-radius on :focus-visible)
    const btn = page.getByTestId('settings-btn');
    const before = await btn.evaluate(el => getComputedStyle(el).borderRadius);
    await page.keyboard.press('Tab');
    await btn.focus();
    expect(await btn.evaluate(el => getComputedStyle(el).borderRadius)).toBe(before);
  });

  test('the theme toggle switches dark/light and the choice survives a reload', async ({ page }) => {
    const html = page.locator('html');
    const startsDark = await html.evaluate(el => el.classList.contains('dark'));
    await page.getByRole('button', { name: 'Switch between light and dark mode' }).click();
    await expect.poll(() => html.evaluate(el => el.classList.contains('dark'))).toBe(!startsDark);
    // UX-1230-39: the button names the mode it switches to.
    await expect(page.getByTestId('theme-toggle')).toHaveText(startsDark ? 'Dark mode' : 'Light mode');
    await page.reload();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    await expect.poll(() => html.evaluate(el => el.classList.contains('dark'))).toBe(!startsDark);
  });
});

test.describe('Theme follows the system and the editor', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  test('[UI-P1-2] Home "Recent" lists each request once with its name and opens the SAVED request (headers kept, variables unresolved)', async ({ page }) => {
    await registerUser(page, 'p12');
    const wsId = await activeWorkspaceId(page);
    const col = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'RecentCol' } })).json();
    await page.request.post(`/api/collections/${col.id ?? col._id}/requests`, { data: { name: 'List widgets', method: 'GET', url: 'https://hist.example.test/{{pathVar}}', headers: [{ key: 'X-Keep', value: 'yes', enabled: true }] } });
    await page.route('https://hist.example.test/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
    await page.reload();
    await treeNode(page, 'RecentCol').click();
    await treeNode(page, 'List widgets').click();
    for (let i = 0; i < 2; i++) {
      const saved = page.waitForResponse(r => /\/history$/.test(r.url()) && r.request().method() === 'POST');
      await page.getByTestId('request-send-btn').click();
      await page.getByRole('button', { name: 'Send without it' }).click({ timeout: 1500 }).catch(() => {});
      await saved;
    }
    await page.getByTestId('close-tab-btn').first().click();
    const rows = page.getByTestId('launchpad-recent-row');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('List widgets');
    await rows.first().click();
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://hist.example.test/{{pathVar}}');
    await page.getByTestId('req-tab-headers').click();
    await expect(page.getByTestId('kv-key-0')).toHaveValue('X-Keep');
  });

  test('[P5.2] first visit follows prefers-color-scheme (light and dark), then the choice persists', async ({ browser }) => {
    for (const scheme of ['light', 'dark'] as const) {
      const ctx = await browser.newContext({ colorScheme: scheme });
      const page = await ctx.newPage();
      await registerUser(page, 'p52');
      const html = page.locator('html');
      await expect.poll(() => html.evaluate((el) => el.classList.contains('dark'))).toBe(scheme === 'dark');
      await page.reload();
      await expect(page.getByTestId('workspace-select')).toBeVisible();
      await expect.poll(() => html.evaluate((el) => el.classList.contains('dark'))).toBe(scheme === 'dark');
      await ctx.close();
    }
  });

  test('[P5.3] the Monaco editor follows the theme switch live', async ({ page }) => {
    await registerUser(page, 'p53');
    await page.getByTestId('create-request-btn').click();
    await page.getByTestId('req-tab-pre-request-script').click();
    const monaco = page.locator('.monaco-editor').first();
    await expect(monaco).toBeVisible({ timeout: 20000 });
    const html = page.locator('html');
    const startsDark = await html.evaluate((el) => el.classList.contains('dark'));
    const isDarkEditor = () => monaco.evaluate((el) => el.classList.contains('vs-dark'));
    expect(await isDarkEditor()).toBe(startsDark);
    await page.getByRole('button', { name: 'Switch between light and dark mode' }).click();
    await expect.poll(isDarkEditor).toBe(!startsDark);
  });
});
});

// UI-HEBREW-NAMES: a truncated Hebrew name was cut at its beginning; every name element takes its direction from the name.
test('UI-HEBREW-NAMES: tab, tab list, search and breadcrumb cut a Hebrew name at its end', async ({ page }) => {
  const name = 'בקשה לבדיקת חשבון הלקוח עם שם ארוך מאוד שלא נכנס בלשונית';
  const { colId } = await scene(page);
  expect((await page.request.post(`/api/collections/${colId}/requests`, { data: { name, method: 'GET', url: 'https://mock.test/x' } })).ok()).toBeTruthy();
  await page.getByTestId(`node-${name}`).click();
  const expectCut = async (el: Locator) => {
    await expect(el).toHaveAttribute('dir', 'auto');
    await expect(el).toHaveCSS('text-align', 'left');
    await expect(el).toHaveCSS('direction', 'rtl');
  };
  await expectCut(page.getByTestId('open-tabs-strip').getByText(name, { exact: true }));
  await expect(page.getByTestId('request-breadcrumb').locator('xpath=..').locator('[aria-current="page"]')).toHaveCSS('text-align', 'left');
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Search collections, folders, requests, or URLs…').fill('חשבון');
  await expectCut(page.getByRole('option').locator('[dir="auto"]').first());
});

test('[FILE-VARS] the top bar says which environment requests are sent with, and the sidebar tab is "Environments"', async ({ page }) => {
  await scene(page, {}, [{ key: 'host', value: 'h', initialValue: 'h', currentValue: 'h', enabled: true }]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator('label[for="env-select"]')).toHaveText('Using');
  await expect(page.getByTestId('env-using-dot')).toHaveAttribute('data-color', 'none'); // an environment is chosen, no color
  await expect(page.getByTestId('tab-environments')).toHaveText('Environments');
  await page.getByTestId('env-select').click();
  await expect(page.getByTestId('env-select-header')).toHaveText('Send requests with');
  await expect(page.getByTestId('env-manage')).toHaveText('Edit environments…');
  await page.getByTestId('env-select-list').getByTestId('env-select-option-none').click();
  await expect(page.getByTestId('env-using-dot')).toHaveAttribute('data-color', 'no-environment');
});

test('[UX-D8] the sidebar is resized with the arrows, and a confirm dialog fits a short window', async ({ page }) => {
  await registerUser(page, 'shell_d8');
  const handle = page.getByTestId('sidebar-resize');
  const before = Number(await handle.getAttribute('aria-valuenow'));
  await handle.press('ArrowRight');
  await expect(handle).toHaveAttribute('aria-valuenow', String(before + 20));
  await handle.press('ArrowLeft');
  await expect(handle).toHaveAttribute('aria-valuenow', String(before));
  await page.setViewportSize({ width: 1100, height: 260 });
  await page.getByTestId('tab-history').click();
  await page.locator('#saveHistoryToggle').click(); // asks before deleting the history
  const box = (await page.getByRole('alertdialog').boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(260);
});

// UX-D1: the status bar follows the network.
test.describe('offline browser', () => {
  test.use({ allowFpErrors: [/Network Error/] }); // going offline can cut a load that is still running
  test('[UX-D1] the status bar says when the browser is offline', async ({ page, context }) => {
    await registerUser(page, 'statusbar');
    await expect(page.getByTestId('connection-status')).toHaveText('Online');
    await context.setOffline(true);
    await expect(page.getByTestId('connection-status')).toHaveText('Offline: changes are not saved');
    await context.setOffline(false);
    await expect(page.getByTestId('connection-status')).toHaveText('Online');
  });
});

// UX-D2: at the width the sidebar opens with, Import and Recycle bin are named, not icon-only.
test('[UX-D2] the default sidebar names Import and Recycle bin', async ({ page }) => {
  await registerUser(page, 'sidelabels');
  await expect(page.getByTestId('import-btn').getByText('Import')).toBeVisible();
  await expect(page.getByTestId('recycle-bin-btn').getByText('Recycle bin')).toBeVisible();
});

// UX-D3: the phone drawer closes with a button, and focus goes in and comes back.
test('[UX-D3] the phone drawer has a close button and keeps focus', async ({ page }) => {
  await registerUser(page, 'drawer');
  await page.setViewportSize({ width: 390, height: 800 });
  const menu = page.getByRole('button', { name: 'Open navigation menu' });
  await menu.click();
  const close = page.getByTestId('sidebar-collapse');
  await expect(close).toBeFocused();
  await close.click();
  await expect(menu).toBeFocused();
});

// UX-D4: the console's error count is part of the button's name.
test('[UX-D4] the console button says how many errors there are', async ({ page }) => {
  await registerUser(page, 'consolea11y');
  await expect(page.getByRole('button', { name: 'Console No errors' })).toBeVisible();
});

// F-j: the action row fits the sidebar at the default and at the smallest width.
test('[F-j] the sidebar action row never spills past the sidebar', async ({ page }) => {
  await registerUser(page, 'rowfit');
  const fits = async () => (await page.getByTestId('workspace-settings-btn').boundingBox())!.x + 32
    <= (await page.locator('#sidebar-nav').boundingBox())!.width;
  await expect.poll(fits).toBe(true);
  await expect(page.getByTestId('recycle-bin-btn').getByText('Recycle bin')).toBeVisible();
  await page.getByTestId('sidebar-resize').press('ArrowLeft');
  await expect.poll(fits).toBe(true);
  for (let i = 0; i < 6; i++) await page.getByTestId('sidebar-resize').press('ArrowLeft'); // down to the minimum
  await expect.poll(fits).toBe(true);
  await expect(page.getByTestId('recycle-bin-btn').getByText('Recycle bin')).toBeHidden();
  // UX-F-s: the three sidebar tabs fit at the minimum width too.
  const tabs = page.getByRole('tablist', { name: 'Sidebar panels' });
  await expect.poll(() => tabs.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
});
