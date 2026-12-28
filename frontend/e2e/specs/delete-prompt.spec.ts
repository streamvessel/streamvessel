import { test, expect } from '../fixtures/extension';
import { clearBucket, listKeys, seedBucket } from '../helpers/s3';
import { openRowMenu, sendHeldDelete } from '../helpers/explorer';
import { sel } from '../helpers/selectors';

// The delete prompt says the delete is permanent, counts what a folder holds, and
// leaves Enter on Cancel. Assertions read MiniStack: a prompt that deletes on the wrong key
// would pass any check of the view alone.

test.describe('Delete prompt (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('a folder: names it, counts its objects, and Enter cancels', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['docs/a.txt', 'docs/b.txt', 'docs/deep/c.txt', 'keep.txt']);
        await openSeeded();

        await openRowMenu(extensionPage, 'docs', 'Delete');
        const dialog = extensionPage.locator(sel.deleteConfirmDialog);
        await expect.soft(extensionPage.locator('.p-dialog-title')).toHaveText('Delete folder?');
        await expect.soft(dialog).toContainText("docs and everything in it will be deleted. This cannot be undone.");
        await expect.soft(dialog.locator('[data-testid="delete-confirm-tally"]')).toContainText('The folder holds 3 objects');
        await expect(extensionPage.locator(sel.deleteConfirmCancel)).toBeFocused();

        await extensionPage.keyboard.press('Enter');
        await expect(dialog).toHaveCount(0);
        expect(await listKeys(s3)).toEqual(['docs/a.txt', 'docs/b.txt', 'docs/deep/c.txt', 'keep.txt']);

        await openRowMenu(extensionPage, 'docs', 'Delete');
        await extensionPage.locator(sel.deleteConfirmAccept).click();
        await sendHeldDelete(extensionPage);
        await expect.poll(() => listKeys(s3), { timeout: 15_000 }).toEqual(['keep.txt']);
    });
});
