import { test, expect } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';
import { openBucketDropdown } from '../../helpers/explorer';

// An AWS connection (no endpoint), so the dialog asks a region; the backend decides the rest.
const AWS = {
    connectionId: 'aws-1', connectionName: 'AWS account', accessKey: 'AKIAEXAMPLE', secretKey: 'x',
    serviceEndpoint: '', pathStyle: false, type: 'cloud' as const,
};

test.describe('create bucket (mocked backend)', () => {
    test('creates from the bucket dropdown, asks the region of an AWS connection, and opens the new bucket',
        async ({ page, mockBackend }) => {
            mockBackend.seedConnection(AWS);
            mockBackend.setBuckets('aws-1', ['alpha', 'gamma']);

            await page.goto('/s3-explorer/aws-1');
            await openBucketDropdown(page, true);

            // The connection names no region, so the list starts on S3's default, by name.
            await expect(page.locator(sel.createBucketRegion)).toHaveValue('US East (N. Virginia) · us-east-1');
            // Typed in capitals: the field folds them, as bucket names are lowercase everywhere.
            await page.locator(sel.createBucketName).fill('Beta-Bucket');
            await page.locator(sel.createBucketRegionList).locator('.p-select-dropdown').click();
            await page.getByRole('option', { name: 'Europe (Ireland) · eu-west-1' }).click();
            await expect(page.locator(sel.createBucketRegion)).toHaveValue('Europe (Ireland) · eu-west-1');
            await page.locator(sel.createBucketSubmit).click();

            await expect(page.locator(sel.createBucketName)).toBeHidden();
            expect(mockBackend.bucketCreateRequests).toEqual([
                { connectionId: 'aws-1', body: { name: 'beta-bucket', region: 'eu-west-1' } },
            ]);
            await expect.soft(page.locator(sel.bucketSelectorDropdown).nth(1)).toContainText('beta-bucket');
            await expect.soft(page.getByText('Bucket beta-bucket created')).toBeVisible();

            // The list behind the dropdown is the server's, now holding the new bucket in order.
            await openBucketDropdown(page);
            await expect(page.locator(sel.dropdownPanel).getByRole('option'))
                .toHaveText(['alpha', 'beta-bucket', 'gamma']);
        });

    test('keeps the dialog open with the provider\'s refusal, and refuses a name already listed without asking',
        async ({ page, mockBackend }) => {
            mockBackend.seedConnection({ ...AWS, serviceEndpoint: 'https://minio.example.com', pathStyle: true });
            mockBackend.setBuckets('aws-1', ['alpha']);
            mockBackend.bucketCreateRefusal = { status: 409, s3ErrorCode: 'BucketAlreadyExists' };

            await page.goto('/s3-explorer/aws-1');
            await openBucketDropdown(page, true);

            await expect.soft(page.locator(sel.createBucketRegion),
                'an unknown server is asked nothing unless the user types a region').toHaveValue('');
            await expect.soft(page.locator(sel.createBucketRegionHelp)).toContainText('server\'s default');

            await page.locator(sel.createBucketName).fill('alpha');
            await expect(page.locator(sel.createBucketNameError)).toContainText('already has');
            await expect(page.locator(sel.createBucketSubmit)).toBeDisabled();

            await page.locator(sel.createBucketName).fill('someone-elses');
            await page.locator(sel.createBucketSubmit).click();
            await expect(page.locator(sel.createBucketNameError)).toContainText('taken by another account');
            await expect(page.locator(sel.createBucketName)).toBeVisible();
            expect(mockBackend.bucketCreateRequests.map(r => r.body.name)).toEqual(['someone-elses']);
        });

    // Where the files would be, not under the selector: the toolbar row keeps its height.
    test('offers a first bucket in the explorer body of an empty connection, in both views', async ({ page, mockBackend }) => {
        mockBackend.seedConnection(AWS);
        mockBackend.setBuckets('aws-1', []);

        await page.goto('/s3-explorer/aws-1');
        await expect(page.locator(sel.noBucketsYet)).toContainText('no buckets yet', { timeout: 15_000 });
        await page.locator(sel.explorerViewToggle).locator('[data-testid="explorer-view-option-explorer"]').click();
        await expect(page.locator(sel.noBucketsYet)).toBeVisible();

        await page.locator(sel.createFirstBucket).click();
        await page.locator(sel.createBucketName).fill('first-bucket');
        await page.locator(sel.createBucketSubmit).click();

        await expect(page.locator(sel.createBucketName)).toBeHidden();
        expect(mockBackend.bucketCreateRequests.map(r => r.body.name)).toEqual(['first-bucket']);
        // Picked as well as made: the body opens it, and the prompt is gone.
        await expect(page.locator(sel.noBucketsYet)).toHaveCount(0);
        await page.locator(sel.storageChip).first().click();
        await expect(page.locator(sel.storagePickerDialog).locator(sel.bucketSelectorDropdown).nth(1))
            .toContainText('first-bucket');
    });

    test('offers nothing on a connection shared with the user', async ({ page, mockBackend }) => {
        mockBackend.seedSharedConnection({
            connectionId: 'c2', connectionName: 'Shared', ownerEmail: 'anna@acme.io', permission: 'FULL',
            serviceEndpoint: '', type: 'cloud',
        });
        mockBackend.setBuckets('c2', ['alpha']);

        await page.goto('/s3-explorer/c2');
        await openBucketDropdown(page);
        await expect(page.locator(sel.dropdownPanel).getByRole('option', { name: 'alpha' })).toBeVisible();
        await expect(page.locator(sel.dropdownPanel).locator(sel.createBucket)).toHaveCount(0);
    });
});
