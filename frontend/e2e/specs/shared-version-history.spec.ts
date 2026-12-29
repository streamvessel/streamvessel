import type { BrowserContext, Page } from '@playwright/test';
import { test, expect } from '../fixtures/extension';
import type { WebMockBackend } from '../fixtures/web';
import { openExplorerView, openFileRowKebab } from '../helpers/explorer';
import { setExtensionStorage } from '../helpers/extension-storage';

const CONNECTION = 'shared-history';
const BUCKET = 'media';

/**
 * A connection shared with the signed-in user whose share has history: Version history lists and
 * restores through the backend's /object/versions routes, as the server grants it. What a restore
 * copies is the server's restore E2E; here the request the app sends, and what the dialog shows.
 */
test.describe('Version history on a shared connection (extension mode, mocked backend)', () => {
    function seedShare(mockBackend: WebMockBackend): void {
        mockBackend.seedSharedConnection({
            connectionId: CONNECTION, connectionName: 'Agency drive', type: 'cloud',
            serviceEndpoint: 'https://s3.eu-west-1.amazonaws.com',
            owned: false, ownerEmail: 'anna@example.com', permission: 'WRITE', history: 'SEE',
            scopes: [{ shareId: 's1', bucket: BUCKET, keyPrefix: '', permission: 'WRITE', history: 'SEE' }],
        });
        mockBackend.setBuckets(CONNECTION, [BUCKET]);
        mockBackend.seedListing(CONNECTION, BUCKET, '', [
            { bucket: BUCKET, key: 'notes.txt', size: 5, lastModified: '2026-12-21T10:30:00Z', permission: 'WRITE', history: 'SEE' },
            { bucket: BUCKET, key: 'brief.txt', size: 5, lastModified: '2026-12-21T10:30:00Z', permission: 'WRITE', history: 'NONE' },
        ]);
        mockBackend.seedObjectContent(CONNECTION, BUCKET, 'notes.txt', 'three');
        mockBackend.seedVersions(CONNECTION, BUCKET, 'notes.txt', [
            { versionId: 'v3', latest: true, lastModified: '2026-12-21T10:30:00Z', body: 'three' },
            { versionId: 'v2', latest: false, lastModified: '2026-12-21T10:20:00Z', body: 'two' },
            { versionId: 'v1', latest: false, lastModified: '2026-12-20T09:00:00Z', body: 'one' },
        ]);
        mockBackend.assistant.versioning.set(`${CONNECTION}|${BUCKET}`, 'ON');
    }

    /** Signed in, as the email flow leaves it (backend-connections.spec.ts walks that flow), on the share. */
    async function openShare(context: BrowserContext, page: Page, extensionId: string): Promise<void> {
        await setExtensionStorage(context, {
            'auth.clientToken': {
                token: 'mock-client-token',
                expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
                email: 'user@example.com',
            },
        });
        await page.goto(`chrome-extension://${extensionId}/index.html#/s3-explorer?open=${CONNECTION}`);
        // A hash change keeps the document, which read the token at boot: reload it.
        await page.reload();
        await openExplorerView(page);
    }

    test('a recipient whose share has history lists the versions and restores the first',
        async ({ context, extensionPage: page, extensionId, mockBackend }) => {
            seedShare(mockBackend);
            await openShare(context, page, extensionId);

            await openFileRowKebab(page, 'notes.txt');
            await page.getByRole('menuitem', { name: 'Version history' }).click();

            const dialog = page.getByTestId('version-history');
            const rows = dialog.getByTestId('version-row');
            await expect(rows).toHaveCount(3, { timeout: 15_000 });
            await rows.last().click();
            await dialog.getByTestId('version-detail-view').getByText('Preview').click();
            await expect(dialog.getByTestId('version-preview')).toContainText('one');
            // History without the purge choice: Delete version is shown, greyed.
            await expect.soft(dialog.getByTestId('version-history-purge')).toBeDisabled();

            await dialog.getByTestId('version-history-restore').click();
            await dialog.getByTestId('version-history-confirm-restore').click();

            await expect(dialog.getByTestId('version-history-toast')).toContainText('Restored');
            await expect(rows).toHaveCount(4);
            expect(mockBackend.versionRestores).toEqual([
                { connectionId: CONNECTION, bucket: BUCKET, key: 'notes.txt', versionId: 'v1' }]);
        });

    test('a file the share gives no history greys Version history, with the reason',
        async ({ context, extensionPage: page, extensionId, mockBackend }) => {
            seedShare(mockBackend);
            await openShare(context, page, extensionId);

            await openFileRowKebab(page, 'brief.txt');
            const entry = page.locator('.p-tieredmenu:visible').getByRole('menuitem', { name: 'Version history' });
            await expect(entry).toHaveAttribute('aria-disabled', 'true');
            expect(mockBackend.versionRestores).toEqual([]);
        });
});
