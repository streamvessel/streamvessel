import { test, expect } from '../fixtures/extension';
import { clearBucket, listKeys, seedBucket } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { expandFolder, openRowMenu } from '../helpers/explorer';
import { MINISTACK_PORT } from '../env';

// SvModule's CUSTOM_ELEMENTS_SCHEMA degrades a mis-imported
// app-transfer-progress to an empty comment with build, lint and unit tests
// all green, and DialogService injected into FileCopyMoveService is the same
// DI trap covered in project_root_service_dialogservice_di -- unit specs mask
// it too. This is the only real guard that the panel opens at all.
test.describe('Transfer progress panel (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('a folder copy opens the panel and lands under Done once it settles', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['src/x.txt', 'src/y.txt', 'src/z.txt', 'dest/.placeholder']);
        await openSeeded();

        await openRowMenu(extensionPage, 'src', 'Copy');
        await openRowMenu(extensionPage, 'dest', 'Paste');

        await expect(extensionPage.locator(sel.transferProgressStrip)).toBeVisible({ timeout: 15_000 });

        // The terminal group, named for what was done, starts collapsed and its rows are absent from the DOM
        // until it is clicked. Against MiniStack the transfer settles fast, so
        // asserting on the row before the group reads "Done" is a race, not a test.
        await expect(extensionPage.locator(sel.transferGroupToggle('uploaded')))
            .toContainText('Copied', { timeout: 30_000 });
        await extensionPage.locator(sel.transferGroupToggle('uploaded')).click();

        await expect(
            extensionPage.locator(`${sel.transferGroup('uploaded')} ${sel.transferFolderToggle('src')}`)
        ).toBeVisible();

        await expect.poll(() => listKeys(s3), { timeout: 15_000 }).toEqual([
            'dest/.placeholder',
            'dest/src/x.txt',
            'dest/src/y.txt',
            'dest/src/z.txt',
            'src/x.txt',
            'src/y.txt',
            'src/z.txt',
        ]);
    });

    test('a failed copy shows under Failed with its reason, and can be retried from the panel', async ({ extensionPage, openSeeded, s3 }) => {
        await seedBucket(s3, ['a/file.txt', 'b/.placeholder']);
        await openSeeded();

        // A flag, not a request count: the SDK retries internally before the error
        // surfaces, so counting requests aborts all or none of one user-level attempt.
        let failNext = true;
        await extensionPage.route(new RegExp(`:${MINISTACK_PORT}/`), async route => {
            if (failNext && route.request().headers()['x-amz-copy-source']) {
                await route.abort();
                return;
            }
            await route.continue().catch(() => { /* torn down with the failed transfer */ });
        });

        await expandFolder(extensionPage, 'a');
        await openRowMenu(extensionPage, 'a/file.txt', 'Copy');
        await openRowMenu(extensionPage, 'b', 'Paste');

        // The Failed group is not in the default-collapsed set, so its row is
        // visible as soon as it exists -- but the SDK retries the aborted request
        // before the error surfaces.
        await expect(extensionPage.locator(sel.transferFailed('file.txt')))
            .toBeVisible({ timeout: 20_000 });
        await expect.soft(extensionPage.locator(sel.transferGroupToggle('failed'))).toContainText('Failed');
        const reason = await extensionPage.locator(sel.transferError('file.txt')).textContent();
        expect.soft(reason?.trim().length).toBeGreaterThan(0);

        failNext = false;
        await extensionPage.locator(sel.transferRetryFailed).click();

        await expect.poll(() => listKeys(s3), { timeout: 20_000 })
            .toEqual(['a/file.txt', 'b/.placeholder', 'b/file.txt']);
    });
});
