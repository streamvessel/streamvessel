import type { Page } from '@playwright/test';
import { test, expect, MOCK_CONNECTION } from '../../fixtures/web';
import { openExplorerView, openFileRowKebab } from '../../helpers/explorer';

/**
 * Version history on web reads through the backend's /object/versions routes. The mock serves a
 * history and the reads, never a restore: what a restore writes is covered by the server's restore E2E
 * and the extension suite (e2e/specs/version-history.spec.ts).
 */
let connectionId: string;

test.beforeEach(async ({ page, mockBackend }) => {
    connectionId = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'history' }).connectionId!;
    mockBackend.setBuckets(connectionId, ['mock-bucket']);
    mockBackend.seedListing(connectionId, 'mock-bucket', '', [
        { bucket: 'mock-bucket', key: 'notes.txt', size: 5, lastModified: '2026-12-21T10:30:00Z' }]);
    mockBackend.seedObjectContent(connectionId, 'mock-bucket', 'notes.txt', 'three');
    mockBackend.seedVersions(connectionId, 'mock-bucket', 'notes.txt', [
        { versionId: 'v3', latest: true, lastModified: '2026-12-21T10:30:00Z', body: 'three' },
        { versionId: 'v2', latest: false, lastModified: '2026-12-21T10:20:00Z', body: 'two' },
        { versionId: 'v1', latest: false, lastModified: '2026-12-20T09:00:00Z', body: 'one' },
    ]);
    mockBackend.assistant.versioning.set(`${connectionId}|mock-bucket`, 'ON');
});

/** The explorer, once the mock answers versioning as a spec set it. */
async function openExplorer(page: Page): Promise<void> {
    await page.goto(`/s3-explorer?open=${connectionId}`);
    await openExplorerView(page);
}

test('the history lists every version, and an old one shows its own text', async ({ page }) => {
    await openExplorer(page);
    await openFileRowKebab(page, 'notes.txt');
    await page.getByRole('menuitem', { name: 'Version history' }).click();

    const dialog = page.getByTestId('version-history');
    const rows = dialog.getByTestId('version-row');
    await expect(rows).toHaveCount(3, { timeout: 15_000 });
    await expect.soft(dialog.getByTestId('version-history-count')).toHaveText('3 versions');
    await expect.soft(dialog.getByTestId('version-history-status')).toHaveText('VERSIONING ON');
    // A text version opens on Changes; Preview shows the version itself.
    await expect.soft(dialog.getByTestId('version-changes')).toContainText('Changed since this version');
    await dialog.getByTestId('version-detail-view').getByText('Preview').click();
    await expect.soft(dialog.getByTestId('version-preview')).toContainText('two');

    await rows.last().click();
    await dialog.getByTestId('version-detail-view').getByText('Preview').click();
    await expect(dialog.getByTestId('version-preview')).toContainText('one');
    await expect.soft(dialog.getByTestId('version-id')).toHaveText('v1');
    await expect.soft(dialog.getByTestId('version-history-restore')).toBeVisible();
});

test('an old version opens in the viewer read-only', async ({ page }) => {
    await openExplorer(page);
    await openFileRowKebab(page, 'notes.txt');
    await page.getByRole('menuitem', { name: 'Version history' }).click();
    const dialog = page.getByTestId('version-history');
    await expect(dialog.getByTestId('version-row')).toHaveCount(3, { timeout: 15_000 });

    await dialog.getByTestId('version-history-open').click();

    const viewer = page.getByTestId('viewer-shell');
    await expect(viewer.getByTestId('viewer-chip-readonly')).toBeVisible({ timeout: 15_000 });
    await expect(viewer.locator('.monaco-editor').first()).toContainText('two', { timeout: 20_000 });
});

// Show deleted sits in the toolbar on a wide pane and in the More menu on a narrow one.
async function showDeletedOffered(page: Page): Promise<boolean> {
    if (await page.locator('app-explorer-actions [data-testid="action-show-deleted"]').first().isVisible()) {
        return true;
    }
    const more = page.locator('[data-testid="action-more"]').first();
    if (!await more.isVisible()) {
        return false;
    }
    await more.click();
    await page.locator('.sv-more-menu .p-menu-item-link').first().waitFor();
    const offered = await page.locator('.sv-more-menu [data-testid="action-show-deleted"]').count() > 0;
    await page.keyboard.press('Escape');
    return offered;
}

// A backend from before deleted files answers GET /versioning with the status alone, and has no
// undelete or Delete version route: nothing that needs them is offered.
test('an older backend offers neither Show deleted nor Delete version', async ({ page }) => {
    await openExplorer(page);
    await expect(page.getByTestId('file-row-notes.txt')).toBeVisible({ timeout: 15_000 });

    await openFileRowKebab(page, 'notes.txt');
    await page.getByRole('menuitem', { name: 'Version history' }).click();
    const dialog = page.getByTestId('version-history');
    await expect(dialog.getByTestId('version-row')).toHaveCount(3, { timeout: 15_000 });
    await expect(dialog.getByTestId('version-history-restore')).toBeVisible();
    await expect(dialog.getByTestId('version-history-purge')).toHaveCount(0);
    await dialog.getByTestId('version-history-close').click();

    expect(await showDeletedOffered(page)).toBe(false);
});

test('a current backend offers Show deleted and Delete version to the owner', async ({ page, mockBackend }) => {
    mockBackend.assistant.versioningFacts.set(`${connectionId}|mock-bucket`, {
        canChange: true, managedByProvider: false, mfaDelete: false, objectLock: false, oldVersionExpiry: 'KEPT_UNTIL_DELETED',
    });
    await openExplorer(page);
    await expect(page.getByTestId('file-row-notes.txt')).toBeVisible({ timeout: 15_000 });

    expect(await showDeletedOffered(page)).toBe(true);

    await openFileRowKebab(page, 'notes.txt');
    await page.getByRole('menuitem', { name: 'Version history' }).click();
    const dialog = page.getByTestId('version-history');
    await expect(dialog.getByTestId('version-row')).toHaveCount(3, { timeout: 15_000 });
    await expect(dialog.getByTestId('version-history-purge')).toBeVisible();
});
