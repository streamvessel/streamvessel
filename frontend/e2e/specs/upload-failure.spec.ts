import { test, expect } from '../fixtures/extension';
import { clearBucket } from '../helpers/s3';
import { dismissToasts } from '../helpers/toast';
import { pickFiles, s3ErrorXml } from '../helpers/upload';

// Extension-mode uploads go through the SDK's own PutObject/UploadPart commands
// straight to the S3 endpoint (MiniStack here), so failures arrive as AWS SDK v3 error objects
// rather than the HttpErrorResponse shape the web-mode spec
// (specs/web/upload-failure.spec.ts) covers. mapUploadError() normalizes both
// shapes into the same UploadErrorCode taxonomy; this spec exercises that
// second shape end to end. The SDK retries 5xx internally (default
// maxAttempts), so the route handler below is hit several times per PUT
// before the upload finally errors.
test.describe('extension upload failure reporting', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    test('a rejected PUT shows the reason and offers a retry', async ({ extensionPage, openSeeded }) => {
        let failNext = true;
        await extensionPage.route(
            url => url.pathname.endsWith('/boom.txt'),
            route => route.request().method() === 'PUT' && failNext
                ? route.fulfill({
                    status: 500,
                    contentType: 'application/xml',
                    body: s3ErrorXml('InternalError', 'boom'),
                })
                : route.continue());

        await openSeeded();

        await pickFiles(extensionPage, [{ name: 'boom.txt' }]);

        await expect(extensionPage.locator('[data-testid="upload-failed-boom.txt"]')).toBeVisible({ timeout: 15_000 });
        await expect(extensionPage.locator('[data-testid="upload-error-boom.txt"]')).toBeVisible();
        await expect(extensionPage.locator('[data-testid="upload-error-boom.txt"]')).toContainText('Server error');
        await expect(extensionPage.locator('[data-testid="upload-overall-counts"]')).toContainText('1 failed');
        await expect(extensionPage.locator('.p-dialog-header')).toContainText('Could not upload boom.txt');
        await expect(extensionPage.locator('.p-toast-message')).toContainText('1 of 1 files failed to upload');
        await dismissToasts(extensionPage);

        failNext = false;
        await extensionPage.locator('[data-testid="upload-retry-failed"]').click();

        await expect(extensionPage.locator('[data-testid="upload-failed-boom.txt"]')).toHaveCount(0);
        await expect(extensionPage.locator('.p-dialog-header')).toContainText('Uploaded boom.txt');
        // The assertion above passes on absence; a lone file that landed shows the header alone,
        // so prove it counts as uploaded rather than merely vanishing.
        await expect(extensionPage.locator('[data-testid="upload-overall-counts"]')).toContainText('uploaded');
        await expect(extensionPage.locator('[data-testid="upload-overall-counts"]')).not.toContainText('failed');
    });
});
