import { test, expect } from '../fixtures/extension';
import { clearBucket, listKeys, seedBucket } from '../helpers/s3';
import { expandFolder, openRowMenu } from '../helpers/explorer';
import { sel } from '../helpers/selectors';

// The transfer panel says what moved where, a folder delete shows
// in it, and renaming an S3 folder says what it costs and can be cancelled.

const panelTitle = '.p-dialog:has([data-testid="transfer-progress-strip"]) .p-dialog-title';

test.describe('Transfer panel and rename dialog (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('the panel is titled with what moved, and where to', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['a/one.txt', 'b/.placeholder']);
        await openSeeded();

        await expandFolder(extensionPage, 'a');
        await openRowMenu(extensionPage, 'a/one.txt', 'Cut');
        await openRowMenu(extensionPage, 'b', 'Paste');

        await expect(extensionPage.locator(panelTitle)).toHaveText('Moved one.txt to b/', { timeout: 15_000 });
    });

    test('a folder delete shows its progress in its own dialog, not the panel', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['docs/a.txt', 'docs/b.txt', 'keep.txt']);
        await openSeeded();

        await openRowMenu(extensionPage, 'docs', 'Delete');
        await extensionPage.locator(sel.deleteConfirmAccept).click();

        await expect(extensionPage.locator(`${sel.folderDeleteDialog} [data-testid="transfer-deletion-docs"]`))
            .toContainText('2 objects deleted', { timeout: 15_000 });
        await expect.soft(extensionPage.locator(sel.folderDeleteTitle)).toHaveText('Deleted docs');
        await expect.soft(extensionPage.locator(panelTitle)).toHaveCount(0);
        expect(await listKeys(s3)).toEqual(['keep.txt']);
    });

    test('renaming an S3 folder says it copies, and Cancel renames nothing', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['docs/a.txt']);
        await openSeeded();

        await openRowMenu(extensionPage, 'docs', 'Rename');
        await expect(extensionPage.locator('[data-testid="rename-copy-hint"]'))
            .toContainText('copies every object in it to the new name');
        await extensionPage.locator('[data-testid="rename-cancel"] button').click();

        await expect(extensionPage.locator('[data-testid="rename-copy-hint"]')).toHaveCount(0);
        expect(await listKeys(s3)).toEqual(['docs/a.txt']);
    });
});
