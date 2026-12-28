import { test, expect } from '../../fixtures/web';
import { sel, rowByName } from '../../helpers/selectors';

test.describe('web connection CORS status (mocked backend)', () => {
    test('edit dialog shows per-bucket tags and Apply CORS surfaces failures', async ({ page, mockBackend }) => {
        mockBackend.seedConnection({
            connectionName: 'cors-conn',
            accessKey: 'AKIAEXAMPLE',
            secretKey: '****masked****',
            serviceEndpoint: 'https://s3.example.com',
            type: 'cloud',
        });
        mockBackend.testBuckets = [
            { name: 'ok-bucket', creationDate: new Date().toISOString(), cors: true, corsStatus: 'CONFIGURED', corsError: null },
            { name: 'locked', creationDate: new Date().toISOString(), cors: false, corsStatus: 'FAILED', corsError: 'AccessDenied' },
        ];
        mockBackend.corsOutcomes = [
            { bucket: 'ok-bucket', status: 'CONFIGURED', error: null },
            { bucket: 'locked', status: 'FAILED', error: 'AccessDenied' },
        ];

        await page.goto('/s3-connections');
        await page.locator(rowByName('cors-conn')).locator(sel.connectionRowEdit).click();
        await expect(page.locator(sel.nameInput)).toBeVisible();

        // Drive the test explicitly rather than relying on the dialog's auto-test:
        // on edit the cloud `type` field's async validator is still PENDING when
        // ngOnInit fires the auto-test, so it early-returns. Clicking after the
        // dialog settles (validator resolved) reliably populates the table.
        await page.getByRole('button', { name: 'Test Connection' }).click();

        const tags = page.locator(sel.bucketCorsStatus);
        await expect(tags).toHaveCount(2);
        await expect(tags.nth(0)).toHaveText('Configured');
        await expect(tags.nth(1)).toHaveText('Failed');

        await expect(page.locator(sel.applyCorsButton)).toHaveText('Apply CORS');
        await page.locator(sel.applyCorsButton).click();
        // Scope to the CORS failure toast so a stale validation toast can't match.
        await expect(
            page.locator('.p-toast-message-text').filter({ hasText: 'locked: AccessDenied' })
        ).toBeVisible();
    });

    test('saves the edited access key before applying CORS', async ({ page, mockBackend }) => {
        mockBackend.seedConnection({
            connectionName: 'stale-conn',
            accessKey: 'AKIAOLD',
            secretKey: '****masked****',
            serviceEndpoint: 'https://s3.example.com',
            type: 'cloud',
        });
        mockBackend.corsOutcomes = [{ bucket: 'mock-bucket', status: 'CONFIGURED', error: null }];

        const calls: string[] = [];
        let putBody: Record<string, unknown> = {};

        // Registered after the fixture's routes; Playwright matches handlers LIFO, so these win.
        await page.route(/\/be\/api\/s3\/connections\/[^/?]+(\?|$)/, async (route, request) => {
            if (request.method() !== 'PUT') {
                await route.fallback();
                return;
            }
            calls.push('put');
            putBody = JSON.parse(request.postData() || '{}');
            await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
        });

        // Applying CORS with the stored credentials, before any save, is what 403s in the bug.
        await page.route(/\/be\/api\/s3\/connections\/[^/?]+\/cors(\?|$)/, async route => {
            const savedFirst = calls.includes('put');
            calls.push('cors');
            await route.fulfill(savedFirst
                ? { status: 200, contentType: 'application/json', body: JSON.stringify(mockBackend.corsOutcomes) }
                : { status: 403, contentType: 'application/json', body: '{}' });
        });

        await page.goto('/s3-connections');
        await page.locator(rowByName('stale-conn')).locator(sel.connectionRowEdit).click();
        await expect(page.locator(sel.nameInput)).toBeVisible();

        const applyCors = page.locator(sel.applyCorsButton);
        await page.locator(sel.accessKeyInput).fill('AKIANEW');
        await expect(applyCors).toHaveText('Save & apply CORS');

        await applyCors.click();

        await expect(page.locator('.p-toast-message-text').filter({ hasText: 'Saved!' })).toBeVisible();
        // The CORS request is still in flight when the Saved! toast appears.
        await expect.poll(() => calls).toEqual(['put', 'cors']);
        expect(putBody['accessKey']).toBe('AKIANEW');
        // buildPayload() must omit the disabled secretKey; the raw variant would PUT the mask.
        expect(putBody).not.toHaveProperty('secretKey');
        await expect(applyCors).toHaveText('Apply CORS');
    });
});
