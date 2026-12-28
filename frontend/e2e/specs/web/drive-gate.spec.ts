import { test, expect, MOCK_CONNECTION } from '../../fixtures/web';
import { withDriveClientId } from '../../helpers/drive-client-id';
import { sel } from '../../helpers/selectors';

const CONNECTION = { ...MOCK_CONNECTION, connectionName: 'drive-gate' };

const NOTES = { bucket: 'mock-bucket', key: 'notes.txt', size: 11, lastModified: '2026-01-01T00:00:00Z' };

// The flag is on in environment.ts, which the dev server compiles; the override is
// belt-and-braces so this still holds if it is ever turned back off.
test.describe('Drive on the web target', () => {

    test('offers both import and send', async ({ page, mockBackend }) => {
        const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
        mockBackend.setBuckets(connectionId, ['mock-bucket']);
        mockBackend.seedListing(connectionId, 'mock-bucket', '', [NOTES]);

        await withDriveClientId(page);
        await page.goto(`/s3-explorer/${connectionId}?features=GOOGLE_DRIVE`);
        await page.locator(sel.explorerViewOptionExplorer).click();
        await expect(page.locator(sel.feFileList)).toBeVisible({ timeout: 10_000 });

        // Import is folder-scoped and needs no selection.
        await expect(page.getByTestId('action-import-from-drive')).toBeVisible();

        // Selected through the checkbox here, and both controls are on
        // screen greyed beforehand, so only "enabled" distinguishes anything.
        await expect(page.locator(sel.feRow('notes.txt'))).toBeVisible();
        await expect(page.locator('[data-testid="action-send-to-drive"] button')).toBeDisabled();

        await page.locator(sel.feRowCheckbox('notes.txt')).click();

        await expect(page.locator('[data-testid="action-download"] button')).toBeEnabled();
        await expect(page.locator('[data-testid="action-send-to-drive"] button')).toBeEnabled();
    });
});
