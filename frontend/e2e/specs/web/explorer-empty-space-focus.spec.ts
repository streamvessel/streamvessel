import { MOCK_BUCKET, MOCK_CONNECTION, test, expect } from '../../fixtures/web';

test.use({ viewport: { width: 1400, height: 800 }, explorerView: 'explorer' });

// PrimeNG makes a splitter's panels focusable, so the click focused the whole panel, and the
// next key press drew the browser's focus ring around it.
test('a click on the space under the rows does not focus the panel around the list', async ({ page, mockBackend }) => {
    const c = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'test' });
    mockBackend.seedBucketKeys(c.connectionId!, MOCK_BUCKET, ['a.txt']);
    await page.goto(`/s3-explorer/${c.connectionId}`);
    const list = page.locator('[data-testid="file-list"]');
    await expect(list.getByText('a.txt')).toBeVisible({ timeout: 15_000 });

    const panel = (await page.locator('.fe-splitter > .p-splitterpanel').nth(1).boundingBox())!;
    const row = (await list.locator('[data-testid="file-row-a.txt"]').boundingBox())!;
    const y = panel.y + panel.height - 60;
    expect(y, 'the click lands under the rows').toBeGreaterThan(row.y + row.height);
    await page.mouse.click(panel.x + panel.width - 60, y);
    await page.keyboard.press('Shift');

    const focused = await page.evaluate(() => {
        const at = document.activeElement!;
        return { panel: at.matches('.p-splitterpanel'), inList: !!at.closest('app-file-list') };
    });
    expect(focused).toEqual({ panel: false, inList: true });
});
