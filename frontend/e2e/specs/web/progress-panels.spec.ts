import { MOCK_BUCKET, MOCK_CONNECTION, test, expect } from '../../fixtures/web';
import { openFileRowKebab } from '../../helpers/explorer';
import { pickFiles } from '../../helpers/upload';

test.use({ viewport: { width: 1280, height: 800 }, explorerView: 'explorer' });

// A position PrimeNG did not know left both panels in the middle of the window, one over the other
// and both over the files.
test('an upload and a rename panel sit in the corner, one above the other', async ({ page, mockBackend }) => {
    const c = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'panels' });
    mockBackend.seedBucketKeys(c.connectionId!, MOCK_BUCKET, ['a.txt']);
    await page.route(/\/be\/api\/s3\/object\/upload-links/, route => route.fulfill({ status: 403, body: '{}' }));
    await page.goto(`/s3-explorer/${c.connectionId}`);
    await expect(page.getByTestId('file-list').getByText('a.txt')).toBeVisible({ timeout: 15_000 });

    await pickFiles(page, [{ name: 'new.txt' }]);
    const panels = page.locator('.sv-progress-dialog');
    await expect(panels).toHaveCount(1);
    await openFileRowKebab(page, 'a.txt');
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await page.getByRole('dialog').getByRole('textbox').fill('b.txt');
    await page.keyboard.press('Enter');
    await expect(panels).toHaveCount(2);

    await expect(async () => {
        const [first, second] = await Promise.all([0, 1].map(async i => (await panels.nth(i).boundingBox())!));
        for (const box of [first, second]) {
            expect(1280 - box.x - box.width, 'from the right edge').toBeLessThanOrEqual(24);
        }
        expect(800 - first.y - first.height, 'from the bottom edge').toBeLessThanOrEqual(24);
        expect(second.y + second.height, 'above the first').toBeLessThanOrEqual(first.y);
    }).toPass({ timeout: 5_000 });
});
