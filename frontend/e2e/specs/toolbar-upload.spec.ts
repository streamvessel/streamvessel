import { test, expect } from '../fixtures/extension';
import { clearBucket, getObjectBody, listKeys, seedBucket } from '../helpers/s3';
import { SELECTED_TREE_ROW, explorerRowByPath } from '../helpers/selectors';
import { pickFiles } from '../helpers/upload';

// Toolbar upload: cloud-upload button -> overlay panel -> app-file-uploader's
// hidden file input (#fu, the non-webkitdirectory one). setInputFiles works on
// hidden inputs, but the overlay must be open so the uploader is in the DOM.

test.describe('Toolbar upload (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('Single file via picker uploads to bucket root', async ({ extensionPage, openSeeded, s3 }) => {
        await openSeeded();

        await pickFiles(extensionPage, [{ name: 'hello.txt', content: 'toolbar says hi' }]);

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['hello.txt']);
        // Content round-trip, not just the key listing.
        expect(await getObjectBody(s3, 'hello.txt')).toBe('toolbar says hi');
    });

    test('Multi-file selection uploads all files', async ({ extensionPage, openSeeded, s3 }) => {
        await openSeeded();

        await pickFiles(extensionPage, [
            { name: 'one.txt', content: '1' },
            { name: 'two.txt', content: '2' },
            { name: 'three.txt', content: '3' },
        ]);

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['one.txt', 'three.txt', 'two.txt']);
    });

    test('Upload lands under the selected folder prefix', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['b/.placeholder']);
        await openSeeded();

        // The toolbar uploader targets selectedNodes[0], so the folder must be selected,
        // not merely current.
        const folderRow = extensionPage.locator(explorerRowByPath('b'));
        await folderRow.locator('.p-checkbox-input').click();
        await expect(folderRow).toHaveClass(SELECTED_TREE_ROW);
        await pickFiles(extensionPage, [{ name: 'hello.txt', content: 'nested' }]);

        await expect.poll(() => listKeys(s3), { timeout: 10_000 })
            .toEqual(['b/.placeholder', 'b/hello.txt']);
    });
});
