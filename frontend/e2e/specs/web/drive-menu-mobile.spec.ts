import { test, expect, MOCK_CONNECTION } from '../../fixtures/web';
import { withDriveClientId } from '../../helpers/drive-client-id';
import { explorerRowByPath, explorerRowMenuByPath, sel } from '../../helpers/selectors';

const CONNECTION = { ...MOCK_CONNECTION, connectionName: 'drive-menu-mobile' };

const FILES = Array.from({ length: 20 }, (_, i) => ({
    bucket: 'mock-bucket',
    key: `file-${String(i).padStart(2, '0')}.txt`,
    size: 11,
    lastModified: '2026-01-01T00:00:00Z',
}));

const PHONE = { width: 390, height: 844 };

// A pointer opens the submenu on hover, which is when PrimeNG measures and places it.
// Only a touch device reaches the tap path, so the viewport alone does not reproduce.
test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

test.describe('the item menu on a phone', () => {

    test('keeps the whole menu on screen when the Drive destinations open', async ({ page, mockBackend }) => {
        // A remembered folder, so the submenu holds two entries rather than one.
        await page.addInitScript(() => localStorage.setItem(
            'kv:DRIVE_DEST_folders', JSON.stringify([{ id: 'folder-1', name: 'Phone uploads' }])));

        const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
        mockBackend.setBuckets(connectionId, ['mock-bucket']);
        mockBackend.seedListing(connectionId, 'mock-bucket', '', FILES);

        await withDriveClientId(page);
        await page.goto(`/s3-explorer/${connectionId}?features=GOOGLE_DRIVE`);
        await expect(page.locator(explorerRowByPath('file-00.txt'))).toBeVisible({ timeout: 15_000 });

        // The lowest row on screen: the popup opens upward from there, so growing it is
        // what pushes the entries below the submenu off the bottom.
        const onScreen = await page.locator('tr[data-testid^="explorer-row-"]').evaluateAll(
            (rows, limit) => rows
                .filter(row => row.getBoundingClientRect().bottom <= limit)
                .map(row => row.getAttribute('data-testid')!.replace('explorer-row-', '')),
            PHONE.height);
        await page.locator(explorerRowMenuByPath(onScreen[onScreen.length - 1])).dispatchEvent('click');

        const parent = page.locator(sel.menuItems)
            .filter({ hasText: /^Send to Drive$/ });
        await expect(parent).toBeVisible();
        await parent.tap();

        // Visibility is not enough: an entry off the side of the screen, or below it,
        // still reports as visible.
        const entry = page.locator('.p-tieredmenu-submenu .p-tieredmenu-item-link')
            .filter({ hasText: /^Phone uploads$/ });
        await expect(entry).toBeVisible();

        const box = await entry.boundingBox();
        expect.soft(box!.x).toBeGreaterThanOrEqual(0);
        expect.soft(box!.x + box!.width).toBeLessThanOrEqual(PHONE.width);

        const menu = await page.locator('.p-tieredmenu-overlay').boundingBox();
        expect.soft(menu!.y).toBeGreaterThanOrEqual(0);
        expect.soft(menu!.y + menu!.height).toBeLessThanOrEqual(PHONE.height);
    });
});
