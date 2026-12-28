import { test, expect } from '../fixtures/extension';
import type { BrowserContext, Page } from '@playwright/test';
import { sel, explorerRowByPath } from '../helpers/selectors';
import { getExtensionStorage, resetExtensionStorage } from '../helpers/extension-storage';
import { makeBaselineStorage } from '../fixtures/constants';
import {
    installMultiRegionS3,
    type BucketRegions,
    type MultiRegionOptions,
    type MultiRegionS3Stub,
} from '../helpers/multi-region-s3-stub';
import { pickFromBucketSelector } from '../helpers/explorer';

const BUCKET_REGIONS: BucketRegions = {
    'us-bucket': 'us-east-1',   // the region the client falls back to
    'eu-bucket': 'eu-central-1',
    'ap-bucket': 'ap-south-1',
};

const CONNECTION_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

/** An AWS connection exactly as the provider template saves it, minus the region. */
function connectionWithoutRegion() {
    return {
        connectionId: CONNECTION_ID,
        connectionName: 'aws-multi-region',
        type: 'local',
        accessKey: 'AKIAE2ETESTKEY',
        secretKey: 'e2e-secret-key',
        serviceEndpoint: '',   // AWS: empty, so the SDK derives s3.<region>.amazonaws.com
        pathStyle: false,
        region: '',            // the state under test
        bucketList: '',
        bucketPath: '',
        assumeRole: false,
    };
}

// The helper waits out the spinner the bucket dropdown shows from mount until
// ListBuckets lands; clicking before that opened an empty panel that never filled in.
const selectBucket = (page: Page, bucket: string) => pickFromBucketSelector(page, 1, bucket);

const rowFor = (bucket: string) => explorerRowByPath(`${bucket}-file.txt`);
const regionKeyFor = (bucket: string) => `s3_region_${CONNECTION_ID}:${bucket}`;

/**
 * An AWS account whose buckets span regions, browsed through a connection with no region set.
 * Out of reach of the unit suite (needs a real SDK error object) and of MiniStack (single-region).
 */
test.describe('Multi-region AWS account (connection has no region)', () => {
    // extensionPage is requested for ordering: its fixture resets storage, which would otherwise
    // wipe the connection seeded below.
    async function seed(
        context: BrowserContext, extensionPage: Page, options: MultiRegionOptions = {},
    ): Promise<MultiRegionS3Stub> {
        const stub = await installMultiRegionS3(extensionPage, BUCKET_REGIONS, options);
        await resetExtensionStorage(context, {
            ...makeBaselineStorage(),
            [`S3C_${CONNECTION_ID}`]: connectionWithoutRegion(),
        });
        return stub;
    }

    async function openExplorer(page: Page, extensionId: string): Promise<void> {
        await page.goto(`chrome-extension://${extensionId}/index.html#/s3-explorer/${CONNECTION_ID}`);
        await expect(page.locator(sel.explorerTree)).toBeVisible({ timeout: 15_000 });
    }

    test('every bucket browses whatever region it lives in, and each region is cached per bucket',
        async ({ extensionPage, extensionId, context }) => {
            await seed(context, extensionPage);
            await openExplorer(extensionPage, extensionId);

            // Ends back on us-east-1 so a region learned for one bucket cannot be left deciding the next.
            for (const bucket of ['us-bucket', 'eu-bucket', 'ap-bucket', 'us-bucket', 'eu-bucket']) {
                await selectBucket(extensionPage, bucket);
                await expect(extensionPage.locator(rowFor(bucket))).toBeVisible({ timeout: 15_000 });
            }

            // The loop already visited both non-default regions, so one read covers both.
            const stored = await getExtensionStorage(context);
            expect.soft(stored[regionKeyFor('eu-bucket')]).toBe('eu-central-1');
            expect.soft(stored[regionKeyFor('ap-bucket')]).toBe('ap-south-1');
            // A learned region is cache state; it must never be written back onto the
            // connection record, which would pin every later bucket to it.
            expect.soft((stored[`S3C_${CONNECTION_ID}`] as { region: string }).region).toBe('');
        });

    /**
     * With GetBucketLocation denied, the `x-amz-bucket-region` header on the 301 is the only thing
     * that can name the region — so this is what pins `parseRegionFromError` reading `$response`.
     */
    test('browses under a least-privilege policy that denies GetBucketLocation', async ({ extensionPage, extensionId, context }) => {
        const stub = await seed(context, extensionPage, { denyGetBucketLocation: true });
        await openExplorer(extensionPage, extensionId);

        await selectBucket(extensionPage, 'eu-bucket');
        await expect(extensionPage.locator(rowFor('eu-bucket'))).toBeVisible({ timeout: 15_000 });

        const stored = await getExtensionStorage(context);
        expect(stored[regionKeyFor('eu-bucket')]).toBe('eu-central-1');
        // Nothing but the 301 header could have supplied that: every location probe was refused.
        expect(stub.requests.some(r => r.operation === 'GetBucketLocation')).toBe(true);
    });

    test('a cached region survives a reload, so the redirect is paid once', async ({ extensionPage, extensionId, context }) => {
        const stub = await seed(context, extensionPage);
        await openExplorer(extensionPage, extensionId);
        await selectBucket(extensionPage, 'eu-bucket');
        await expect(extensionPage.locator(rowFor('eu-bucket'))).toBeVisible({ timeout: 15_000 });

        // Cold start: nothing knew where eu-bucket lived, so us-east-1 was tried first.
        expect(stub.requests.filter(r => r.bucket === 'eu-bucket').map(r => r.region)).toContain('us-east-1');

        await extensionPage.reload();
        await expect(extensionPage.locator(sel.explorerTree)).toBeVisible({ timeout: 15_000 });

        // Mark after the reload's own auto-selection, then force two real dropdown changes —
        // re-selecting the already-selected bucket fires no onChange and would issue nothing.
        const mark = stub.requests.length;
        await selectBucket(extensionPage, 'us-bucket');
        await expect(extensionPage.locator(rowFor('us-bucket'))).toBeVisible({ timeout: 15_000 });
        await selectBucket(extensionPage, 'eu-bucket');
        await expect(extensionPage.locator(rowFor('eu-bucket'))).toBeVisible({ timeout: 15_000 });

        const warm = stub.requests.slice(mark).filter(r => r.bucket === 'eu-bucket');
        expect(warm.length).toBeGreaterThan(0);
        expect([...new Set(warm.map(r => r.region))]).toEqual(['eu-central-1']);
    });
});
