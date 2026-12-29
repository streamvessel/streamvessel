import type { Page } from '@playwright/test';
import { MOCK_BUCKET, MOCK_CONNECTION, test, expect, WebMockBackend } from '../../fixtures/web';
import { menuItem, openFileRowKebab } from '../../helpers/explorer';
import { explorerRowByPath, explorerRowMenuByPath, sel } from '../../helpers/selectors';

/** An item's menu shows a key beside an entry, and the key works while the menu is open. */

const VIEWS = {
    explorer: (page: Page) => openFileRowKebab(page, 'b.txt'),
    'tree-table': async (page: Page) => {
        await expect(page.locator(explorerRowByPath('b.txt'))).toBeVisible({ timeout: 15_000 });
        await page.locator(explorerRowMenuByPath('b.txt')).dispatchEvent('click');
    },
} as const;

for (const view of Object.keys(VIEWS) as (keyof typeof VIEWS)[]) {
    test.describe(`in the ${view} view`, () => {
        test.use({ explorerView: view });

        async function openMenu(page: Page, mockBackend: WebMockBackend): Promise<void> {
            const c = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'test' });
            mockBackend.seedBucketKeys(c.connectionId!, MOCK_BUCKET, ['a.txt', 'b.txt']);
            await page.goto(`/s3-explorer/${c.connectionId}`);
            await VIEWS[view](page);
            await expect(menuItem(page, 'Rename')).toBeVisible();
        }

        test('F2 renames the item the menu is for', async ({ page, mockBackend }) => {
            await openMenu(page, mockBackend);
            await page.keyboard.press('F2');
            await expect(page.locator('.p-tieredmenu-overlay')).toHaveCount(0);
            await expect(page.locator('input:focus')).toHaveValue('b.txt');
        });

        test('Delete deletes it, and it alone', async ({ page, mockBackend }) => {
            await openMenu(page, mockBackend);
            await page.keyboard.press('Delete');
            await expect(page.getByText('Deleted b.txt')).toBeVisible();
            await expect(page.locator('.p-tieredmenu-overlay')).toHaveCount(0);
        });

        test('Copy and Properties run from their keys too', async ({ page, mockBackend }) => {
            await openMenu(page, mockBackend);
            await page.keyboard.press('ControlOrMeta+c');
            await expect(page.locator('.p-tieredmenu-overlay')).toHaveCount(0);
            await expect(page.locator(sel.clipboardStrip)).toContainText('b.txt');
            await VIEWS[view](page);
            await expect(menuItem(page, 'Properties')).toBeVisible();
            await page.keyboard.press('Alt+Enter');
            await expect(page.getByRole('dialog')).toContainText('b.txt');
        });
    });
}
