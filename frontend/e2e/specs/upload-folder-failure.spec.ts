import { test, expect } from '../fixtures/extension';
import { clearBucket } from '../helpers/s3';
import { sel } from '../helpers/selectors';
import { dismissToasts } from '../helpers/toast';
import { pickFolder, s3ErrorXml, FOLDER_UPLOAD_FIXTURE } from '../helpers/upload';

// A folder upload collapses to ONE row in the progress panel, with its files as
// children -- so a single bad file among ninety is only reachable by expanding it.
// Unit tests cover the grouping in isolation; this covers the rendered panel, which
// is the only level that catches a dropped imports[] entry (CUSTOM_ELEMENTS_SCHEMA
// renders <p-progressBar> as an empty comment with build, lint and unit all green).
test.describe('folder upload with a failing file', () => {
    // The 20s wait below sits inside the default 30s budget, after connection setup and
    // with the SDK retrying the 500 internally. Give it room rather than flake.
    test.setTimeout(90_000);

    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('puts the folder in Failed and reveals the bad file when expanded', async ({ extensionPage, openSeeded }) => {
        await extensionPage.route(
            url => url.pathname.endsWith('/boom.txt'),
            route => route.request().method() === 'PUT'
                ? route.fulfill({
                    status: 500,
                    contentType: 'application/xml',
                    body: s3ErrorXml('InternalError', 'boom'),
                })
                : route.continue());

        await openSeeded();

        await pickFolder(extensionPage, FOLDER_UPLOAD_FIXTURE);

        // The folder is one row, and it lands in Failed -- the first group in the panel.
        const failedGroup = extensionPage.locator(sel.uploadGroup('failed'));
        await expect(failedGroup).toBeVisible({ timeout: 20_000 });
        await expect(failedGroup.locator('[data-testid="upload-dir-failed"]')).toBeVisible();
        await expect(failedGroup.locator('[data-testid^="upload-folder-toggle-"]')).toHaveCount(1);

        // Its children are not rendered until it is expanded.
        await expect(extensionPage.locator('[data-testid="upload-failed-boom.txt"]')).toHaveCount(0);

        await extensionPage.locator(sel.uploadFolderToggle('folder-upload')).click();

        await expect(extensionPage.locator('[data-testid="upload-failed-boom.txt"]')).toBeVisible();
        await expect(extensionPage.locator('[data-testid="upload-error-boom.txt"]'))
            .toContainText('Server error');
        // Failed children sort first, so the bad file is the folder's opening row.
        await expect(extensionPage.locator(
            `${sel.uploadFolderChildren('folder-upload')} [data-testid^="upload-failed-"], ${sel.uploadFolderChildren('folder-upload')} [data-testid="upload-row-done"]`,
        ).first()).toContainText('boom.txt');

        await expect(extensionPage.locator('[data-testid="upload-overall-counts"]')).toContainText('1 failed');
        await dismissToasts(extensionPage);
    });
});
