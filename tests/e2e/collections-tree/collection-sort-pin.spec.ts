import { test, expect } from '../fixtures';
import { registerUser, createCollectionUi, openNodeMenu, treeNode } from '../helpers';
import { seedRequest } from '../requests/seed';

test.describe('Collection menu and sort', () => {
  test('collections sort by name, creation or manual order, and the choice is kept per user across a reload', async ({ page }) => {
    await registerUser(page, 'colsort');
    for (const n of ['Bravo', 'Alpha', 'Charlie']) await createCollectionUi(page, n);
    const names = () => page.locator('[data-testid="node-Bravo"], [data-testid="node-Alpha"], [data-testid="node-Charlie"]').allTextContents();
    const sort = page.getByTestId('collection-sort-select');
    expect(await names()).toEqual(['Bravo', 'Alpha', 'Charlie']);
    await expect(sort).toHaveValue('manual');

    const saved = page.waitForResponse(r => r.url().includes('/auth/settings') && r.request().method() === 'PUT');
    await sort.selectOption('name');
    expect((await saved).ok()).toBeTruthy();
    await expect.poll(names).toEqual(['Alpha', 'Bravo', 'Charlie']);

    // Kept on the server, not just in this browser.
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(treeNode(page, 'Alpha')).toBeVisible();
    await expect(sort).toHaveValue('name');
    await expect.poll(names).toEqual(['Alpha', 'Bravo', 'Charlie']);

    await sort.selectOption('created');
    await expect.poll(names).toEqual(['Charlie', 'Alpha', 'Bravo']);
    await sort.selectOption('manual');
    await expect.poll(names).toEqual(['Bravo', 'Alpha', 'Charlie']);
  });
});

test.describe('Pinned collections', () => {
  test('a pinned collection stays on top across sort modes and reloads, and unpinning restores the order', async ({ page }) => {
    await registerUser(page, 'colpin');
    for (const n of ['Bravo', 'Alpha', 'Charlie']) await createCollectionUi(page, n);
    const names = () => page.locator('[data-testid="node-Bravo"], [data-testid="node-Alpha"], [data-testid="node-Charlie"]').allTextContents();
    expect(await names()).toEqual(['Bravo', 'Alpha', 'Charlie']);

    const pin = page.getByTestId('pin-Charlie');
    await expect(pin).toHaveAttribute('aria-pressed', 'false');
    const saved = page.waitForResponse(r => r.url().includes('/auth/settings') && r.request().method() === 'PUT');
    await treeNode(page, 'Charlie').hover();
    await pin.click();
    expect((await saved).ok()).toBeTruthy();
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(names).toEqual(['Charlie', 'Bravo', 'Alpha']);

    await page.getByTestId('collection-sort-select').selectOption('name');
    await expect.poll(names).toEqual(['Charlie', 'Alpha', 'Bravo']);

    // Kept on the server, not just in this browser.
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(treeNode(page, 'Alpha')).toBeVisible();
    await expect.poll(names).toEqual(['Charlie', 'Alpha', 'Bravo']);

    // Unpin from the context menu.
    await openNodeMenu(page, 'Charlie');
    await page.getByTestId('action-menu-unpin').click();
    await expect.poll(names).toEqual(['Alpha', 'Bravo', 'Charlie']);
    await expect(page.getByTestId('pin-Charlie')).toHaveAttribute('aria-pressed', 'false');
  });

  test('[UI-P1-12] request rows are compact: the name truncates on one line and the method label is right-aligned', async ({ page }) => {
    await seedRequest(page, 'treerow', 'https://example.test/x');
    const name = page.getByTestId('node-Req');
    await expect(name).toHaveCSS('text-overflow', 'ellipsis');
    await expect(name).toHaveCSS('white-space', 'nowrap');
    await expect(name.locator('xpath=preceding-sibling::span[1]')).toHaveCSS('text-align', 'right');
  });
});
