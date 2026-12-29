import type { Page } from '@playwright/test';
import { MOCK_BUCKET, MOCK_CONNECTION, test, expect, type WebMockBackend } from '../../fixtures/web';
import { menuItem, openFileRowKebab } from '../../helpers/explorer';
import { sel } from '../../helpers/selectors';

async function openExplorer(page: Page, mockBackend: WebMockBackend): Promise<void> {
    const c = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'test' });
    mockBackend.seedBucketKeys(c.connectionId!, MOCK_BUCKET, ['a.txt', 'b.txt', 'c.txt']);
    await page.goto(`/s3-explorer/${c.connectionId}`);
    await expect(page.locator(sel.feRow('c.txt'))).toBeVisible({ timeout: 15_000 });
}

/** How far the menu of the first pane's last row sits clear of its button, on either side. */
async function menuGaps(page: Page): Promise<{ right: number; left: number }> {
    const button = (await page.locator('app-explorer-pane').first().locator(sel.feRowMenu('c.txt')).boundingBox())!;
    const menu = (await page.locator('.p-tieredmenu-overlay').boundingBox())!;
    expect(menu.height, 'precondition: it fits neither above nor below').toBeGreaterThan(button.y);
    return { right: menu.x - (button.x + button.width), left: button.x - (menu.x + menu.width) };
}

/**
 * In a window too short for the menu above or below its button, it opened over the button, with
 * the pointer on whatever entry landed there: a second click could run Delete.
 */
test.describe('a menu too tall for either side of its button opens beside it', () => {
    test.use({ viewport: { width: 1600, height: 520 }, explorerView: 'explorer' });

    test('on the right, where a pane after the list leaves it room', async ({ page, mockBackend }) => {
        await openExplorer(page, mockBackend);
        await page.locator('[data-testid="add-pane"]').click();
        await expect(page.locator(sel.feRow('c.txt'))).toHaveCount(2);
        await openFileRowKebab(page, 'c.txt', page.locator('app-explorer-pane').first());
        await expect(menuItem(page, 'Rename')).toBeVisible();
        // Polled: the menu grows to its size as it opens.
        await expect.poll(async () => (await menuGaps(page)).right).toBeGreaterThanOrEqual(-1);
    });

    test('on the left, where the list ends at the window', async ({ page, mockBackend }) => {
        await openExplorer(page, mockBackend);
        await openFileRowKebab(page, 'c.txt');
        await expect(menuItem(page, 'Rename')).toBeVisible();
        await expect.poll(async () => (await menuGaps(page)).left).toBeGreaterThanOrEqual(-1);
    });
});
