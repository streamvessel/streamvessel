import { test, expect } from '../fixtures/extension';
import { DeleteBucketCommand, HeadBucketCommand } from '@aws-sdk/client-s3';
import { sel, explorerRowByPath } from '../helpers/selectors';
import { getExtensionStorage, resetExtensionStorage } from '../helpers/extension-storage';
import { makeBaselineStorage } from '../fixtures/constants';
import { installMultiRegionS3 } from '../helpers/multi-region-s3-stub';
import { openBucketDropdown, saveAndOpenConnection } from '../helpers/explorer';
import { getMinistackS3 } from '../helpers/s3';

test.describe('Create bucket', () => {
    test('creates a bucket on MiniStack from the bucket dropdown and opens it', async ({ extensionPage }) => {
        // Sorts after e2e-default-bucket, and is deleted below: the selector auto-picks buckets[0],
        // and every later spec shares this one MiniStack.
        const name = `e2e-zz-created-${Date.now().toString(36)}`;
        const s3 = getMinistackS3();
        try {
            await saveAndOpenConnection(extensionPage, 'create-bucket');
            await openBucketDropdown(extensionPage, true);

            await expect.soft(extensionPage.locator(sel.createBucketRegion),
                'a MiniStack endpoint is no known provider: an optional region, left empty').toHaveValue('');
            await extensionPage.locator(sel.createBucketName).fill('e2e-default-bucket');
            await expect.soft(extensionPage.locator(sel.createBucketNameError)).toContainText('already has');

            await extensionPage.locator(sel.createBucketName).fill(name);
            await extensionPage.locator(sel.createBucketSubmit).click();
            await expect(extensionPage.locator(sel.createBucketName)).toBeHidden({ timeout: 15_000 });

            await expect(extensionPage.locator(sel.bucketSelectorDropdown).nth(1)).toContainText(name);
            await expect(extensionPage.getByText(`Bucket ${name} created`)).toBeVisible();
            // Real, not just listed: MiniStack answers HeadBucket for it.
            await s3.send(new HeadBucketCommand({ Bucket: name }));
        } finally {
            await s3.send(new DeleteBucketCommand({ Bucket: name })).catch(() => undefined);
        }
    });

    test('an AWS bucket goes to the region asked for, and browses there without a redirect',
        async ({ extensionPage, extensionId, context }) => {
            const connectionId = 'cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee';
            const stub = await installMultiRegionS3(extensionPage, { 'us-bucket': 'us-east-1' });
            await resetExtensionStorage(context, {
                ...makeBaselineStorage(),
                [`S3C_${connectionId}`]: {
                    connectionId, connectionName: 'aws-create', type: 'local',
                    accessKey: 'AKIAE2ETESTKEY', secretKey: 'e2e-secret-key',
                    // No endpoint of its own: the one kind of AWS connection that browses every
                    // region, and so the one whose dialog lets the region be chosen.
                    serviceEndpoint: '', pathStyle: false, region: '',
                    bucketList: '', bucketPath: '', assumeRole: false,
                },
            });
            await extensionPage.goto(`chrome-extension://${extensionId}/index.html#/s3-explorer/${connectionId}`);
            await expect(extensionPage.locator(sel.explorerTree)).toBeVisible({ timeout: 15_000 });

            await openBucketDropdown(extensionPage, true);
            await expect(extensionPage.locator(sel.createBucketRegion)).toHaveValue('US East (N. Virginia) · us-east-1');
            await extensionPage.locator(sel.createBucketName).fill('new-eu-bucket');
            await extensionPage.locator(sel.createBucketRegionList).locator('.p-select-dropdown').click();
            await extensionPage.getByRole('option', { name: 'Europe (Ireland) · eu-west-1' }).click();
            await expect(extensionPage.locator(sel.createBucketRegion)).toHaveValue('Europe (Ireland) · eu-west-1');
            await extensionPage.locator(sel.createBucketSubmit).click();
            await expect(extensionPage.locator(sel.createBucketName)).toBeHidden({ timeout: 15_000 });

            const creates = stub.requests.filter(r => r.operation === 'CreateBucket');
            expect(creates.map(r => ({ bucket: r.bucket, region: r.region }))).toEqual([{ bucket: 'new-eu-bucket', region: 'eu-west-1' }]);
            expect(creates[0].body).toContain('<LocationConstraint>eu-west-1</LocationConstraint>');

            // Opened at once, and in its own region from the first request: the create left the hint.
            await expect(extensionPage.locator(explorerRowByPath('new-eu-bucket-file.txt'))).toBeVisible({ timeout: 15_000 });
            const reads = stub.requests.filter(r => r.bucket === 'new-eu-bucket' && r.operation !== 'CreateBucket');
            expect.soft([...new Set(reads.map(r => r.region))]).toEqual(['eu-west-1']);
            expect.soft((await getExtensionStorage(context))[`s3_region_${connectionId}:new-eu-bucket`]).toBe('eu-west-1');
        });
});
