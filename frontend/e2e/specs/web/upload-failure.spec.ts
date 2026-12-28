import { test, expect, MOCK_CONNECTION } from '../../fixtures/web';
import type { WebMockBackend } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';
import { dismissToasts } from '../../helpers/toast';
import { pickFiles, s3ErrorXml } from '../../helpers/upload';
import type { Page } from '@playwright/test';

// Web-mode uploads go presigned-link -> PUT: a small file's link comes from
// POST /be/api/s3/object/upload-links (a batch), or GET /be/api/s3/object?...&upload=true when
// it is signed alone, and the file body is then PUT straight to that target. The mockBackend
// fixture models none of these, so this spec wires them itself. Playwright matches page.route()
// handlers LIFO, so routes registered here take precedence over the fixture's.
const UPLOAD_TARGET = 'https://s3.example.com/mock-bucket/upload-target';

async function stubUpload(page: Page, respond: () => { status: number; body: string }): Promise<void> {
    await page.route(/\/be\/api\/s3\/object\/upload-links/, route => {
        const { keys } = route.request().postDataJSON() as { keys: string[] };
        return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ links: keys.map(key => ({ key, url: UPLOAD_TARGET })), expiresInMinutes: 60 }),
        });
    });
    await page.route(/\/be\/api\/s3\/object.*upload=true/, route => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ presignedLink: UPLOAD_TARGET }),
    }));
    await page.route(UPLOAD_TARGET, route => {
        const { status, body } = respond();
        return route.fulfill({ status, contentType: 'application/xml', body });
    });
}

async function openExplorer(page: Page, mockBackend: WebMockBackend): Promise<void> {
    const connection = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'upload-failure' });
    mockBackend.setBuckets(connection.connectionId!, ['mock-bucket']);
    mockBackend.seedListing(connection.connectionId!, 'mock-bucket', '', []);
    await page.goto(`/s3-explorer/${connection.connectionId!}`);
    await expect(page.locator(sel.explorerTree)).toBeVisible();
}

const pickFile = (page: Page, name: string) => pickFiles(page, [{ name }]);

test.describe('web upload failure reporting and retry', () => {
    test('a rejected upload shows the reason, not a stalled progress bar', async ({ page, mockBackend }) => {
        await openExplorer(page, mockBackend);
        await stubUpload(page, () => ({
            status: 400,
            body: s3ErrorXml('EntityTooLarge', 'Your proposed upload exceeds the maximum allowed size'),
        }));

        await pickFile(page, 'too-big.bin');

        await expect(page.locator('[data-testid="upload-failed-too-big.bin"]')).toBeVisible();
        const errorText = page.locator('[data-testid="upload-error-too-big.bin"]');
        await expect(errorText).toBeVisible();
        // The provider's limit is not knowable from EntityTooLarge, so the message must not
        // name one — 5 TB would be false for a provider capping well below it.
        await expect(errorText).toContainText('too large by the server');
        await expect(errorText).not.toContainText('5 TB');

        await expect(page.locator('[data-testid="upload-overall-counts"]')).toContainText('1 failed');
        await expect(page.locator('.p-dialog-header')).toContainText('Could not upload too-big.bin');
        await expect(
            page.locator('.p-toast-message-text').filter({ hasText: '1 of 1 files failed to upload' })
        ).toBeVisible();

        // Non-retryable: EntityTooLarge maps to SIZE_REJECTED, which is not in the retryable set.
        await expect(page.locator('[data-testid="upload-retry-failed"]')).toHaveCount(0);

        await dismissToasts(page);
    });

    test('a transient failure offers a retry that succeeds', async ({ page, mockBackend }) => {
        await openExplorer(page, mockBackend);
        let failNext = true;
        await stubUpload(page, () => failNext
            ? { status: 500, body: s3ErrorXml('InternalError', 'We encountered an internal error') }
            : { status: 200, body: '' });

        await pickFile(page, 'flaky.bin');

        const errorText = page.locator('[data-testid="upload-error-flaky.bin"]');
        await expect(errorText).toBeVisible();
        await expect(errorText).toContainText('Server error');

        const retryButton = page.locator('[data-testid="upload-retry-failed"]');
        await expect(retryButton).toBeVisible();

        await dismissToasts(page);

        failNext = false;
        await retryButton.click();

        await expect(page.locator('[data-testid="upload-failed-flaky.bin"]')).toHaveCount(0);
        await expect(page.locator('[data-testid="upload-error-flaky.bin"]')).toHaveCount(0);
        await expect(page.locator('.p-dialog-header')).toContainText('Uploaded flaky.bin');
        // Both assertions above pass on absence; a lone file that landed shows the header alone,
        // so prove it counts as uploaded rather than merely vanishing.
        await expect(page.locator('[data-testid="upload-overall-counts"]')).toContainText('uploaded');
        await expect(page.locator('[data-testid="upload-overall-counts"]')).not.toContainText('failed');
        // Finished is said outright: a full progress bar read as an upload still going.
        await expect(page.locator('[data-testid="upload-overall-complete"]')).toHaveText('Upload complete');
        await expect(page.locator('[data-testid="upload-overall-bar"]')).toHaveCount(0);
    });

    test('a second upload still works after a failed one', async ({ page, mockBackend }) => {
        await openExplorer(page, mockBackend);
        let succeed = false;
        await stubUpload(page, () => succeed
            ? { status: 200, body: '' }
            : { status: 400, body: s3ErrorXml('EntityTooLarge', 'Your proposed upload exceeds the maximum allowed size') });

        await pickFile(page, 'first-fails.bin');

        await expect(page.locator('[data-testid="upload-failed-first-fails.bin"]')).toBeVisible();
        await expect(page.locator('[data-testid="upload-error-first-fails.bin"]')).toBeVisible();

        await dismissToasts(page);

        succeed = true;
        await pickFile(page, 'second-succeeds.bin');

        // Regression guard: the first failure must not have torn down the upload
        // pipeline (the original bug) — the second, different file has to actually upload.
        await expect(page.locator('[data-testid="upload-error-second-succeeds.bin"]')).toHaveCount(0);
        await expect(page.locator('[data-testid="upload-failed-second-succeeds.bin"]')).toHaveCount(0);
        await expect(page.locator('.p-dialog-header')).toContainText('Uploaded 1 of 2');

        // The first file's failure row is still there, untouched by the second upload.
        await expect(page.locator('[data-testid="upload-failed-first-fails.bin"]')).toBeVisible();
    });
});
