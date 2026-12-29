import { MOCK_BUCKET, MOCK_CONNECTION, test, expect } from '../../fixtures/web';
import { menuItem, openFileRowKebab } from '../../helpers/explorer';
import { sel } from '../../helpers/selectors';

/**
 * In a window too short for the menu above or below its button, it opened over the button, with
 * the pointer on whatever entry landed there: a second click could run Delete.
 */
for (const { side, width } of [{ side: 'right', width: 1600 }, { side: 'left', width: 900 }]) {
    test.describe(`with room on the ${side}`, () => {
        test.use({ viewport: { width, height: 520 }, explorerView: 'explorer' });

        test('a menu too tall for either side of its button opens beside it', async ({ page, mockBackend }) => {
            const c = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'test' });
            mockBackend.seedBucketKeys(c.connectionId!, MOCK_BUCKET, ['a.txt', 'b.txt', 'c.txt']);
            await page.goto(`/s3-explorer/${c.connectionId}`);
            await openFileRowKebab(page, 'c.txt');
            await expect(menuItem(page, 'Rename')).toBeVisible();

            const button = (await page.locator(sel.feRowMenu('c.txt')).boundingBox())!;
            // Polled: the menu grows to its size as it opens.
            await expect.poll(async () => {
                const menu = (await page.locator('.p-tieredmenu-overlay').boundingBox())!;
                expect(menu.height, 'precondition: it fits neither above nor below').toBeGreaterThan(button.y);
                return side === 'right' ? menu.x - (button.x + button.width) : button.x - (menu.x + menu.width);
            }).toBeGreaterThanOrEqual(-1);
        });
    });
}
