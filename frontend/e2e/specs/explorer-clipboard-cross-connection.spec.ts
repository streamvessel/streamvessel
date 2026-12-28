import { test, expect } from '../fixtures/extension';
import type { Page } from '@playwright/test';
import { clearBucket, listKeys, seedBucket } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { expandFolder, openRowMenu, pickFromBucketSelector } from '../helpers/explorer';
import { setExtensionStorage } from '../helpers/extension-storage';
import { makeConnectionSeed } from '../helpers/connection-seed';
import { MINISTACK_DEFAULT_BUCKET, MINISTACK_SECOND_BUCKET } from '../fixtures/ministack';

// Both records carry an explicit bucketPath so each opens straight into its own bucket:
// the selector otherwise auto-picks buckets[0] for both, addressing one storage twice.
const SOURCE_OVERRIDES = {
    connectionName: 'source-conn',
    bucketPath: MINISTACK_DEFAULT_BUCKET,
};
const DESTINATION = makeConnectionSeed({
    connectionId: '5eeded00-0000-4000-8000-000000000002',
    connectionName: 'destination-conn',
    bucketPath: MINISTACK_SECOND_BUCKET,
});

/**
 * Switch connection through the in-app dropdown.
 *
 * Not a goto: the clipboard lives in an SvModule-provided service, so a document
 * reload would empty it and every assertion below would pass for the wrong reason.
 */
async function selectConnection(page: Page, name: string): Promise<void> {
    await pickFromBucketSelector(page, 0, name);
    await expect(page.locator(sel.bucketSelectorDropdown).nth(0)).toContainText(name);
}

// The clipboard is the only surface that REFUSES a cross-connection cut; a drag
// downgrades it to a copy instead (explorer-pane-drag.spec.ts). Extension mode is
// the only target that serves either.
test.describe('Clipboard across two connections (extension mode, MiniStack backend)', () => {
    // extensionPage is requested for ordering: its fixture resets storage, which would
    // otherwise wipe the destination record written below.
    test.beforeEach(async ({ s3, context, extensionPage }) => {
        expect(extensionPage).toBeTruthy();
        await clearBucket(s3, MINISTACK_DEFAULT_BUCKET);
        await clearBucket(s3, MINISTACK_SECOND_BUCKET);
        await seedBucket(s3, ['a/file.txt'], MINISTACK_DEFAULT_BUCKET);
        await seedBucket(s3, ['in/.placeholder'], MINISTACK_SECOND_BUCKET);
        // Merged before openSeeded navigates, so the connection dropdown lists both.
        await setExtensionStorage(context, { [DESTINATION.storageKey]: DESTINATION.record });
    });

    // The second bucket is run-global; leaving objects in it would outlive this file.
    test.afterAll(async ({ s3 }) => {
        await clearBucket(s3, MINISTACK_SECOND_BUCKET);
    });

    test('a copy pastes into the other connection, leaving the original', async ({
        extensionPage, openSeeded, s3,
    }) => {
        await openSeeded(SOURCE_OVERRIDES);

        // Load-bearing: both records dial one server here, so the object lands either way.
        // Only the absence of a server-side CopyObject proves the destination client wrote it.
        const serverSideCopies: string[] = [];
        extensionPage.on('request', request => {
            if (request.headers()['x-amz-copy-source']) {
                serverSideCopies.push(request.url());
            }
        });

        await expandFolder(extensionPage, 'a');
        await openRowMenu(extensionPage, 'a/file.txt', 'Copy');

        await selectConnection(extensionPage, 'destination-conn');
        await openRowMenu(extensionPage, 'in', 'Paste');

        await expect.poll(() => listKeys(s3, MINISTACK_SECOND_BUCKET), { timeout: 20_000 })
            .toEqual(['in/.placeholder', 'in/file.txt']);
        expect(serverSideCopies).toEqual([]);

        // A move would have cleared the hold, and its delete could still be in flight
        // when the source is read — the strip settles that without racing.
        await expect(extensionPage.locator(sel.clipboardStrip)).toContainText('Copied file.txt');
        expect(await listKeys(s3, MINISTACK_DEFAULT_BUCKET)).toEqual(['a/file.txt']);
    });

});
