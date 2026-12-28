import filesize from 'filesize';
import { test, expect, MOCK_CONNECTION } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';

const CONNECTION = { ...MOCK_CONNECTION, connectionName: 'bucket-size-cloud' };

// Partial -> Continue -> complete is covered here, against the mock, at no seeding cost:
// reproducing it against MiniStack would need tens of thousands of seeded objects or a
// patchable chunk-size constant (e2e/specs/bucket-size.spec.ts explains why neither is done).
//
// MAINTENANCE is on in environment.ts as of 2026-09-25, so the web dev server needs no override.
// Every page.goto below keeps `&features=MAINTENANCE` regardless, stating this spec's own
// precondition rather than inheriting the default (see e2e/specs/web/bucket-exposure.spec.ts,
// which documents the same requirement for its sibling feature).
test.describe('web bucket size (mocked backend)', () => {
    test('counts a bucket in chunks and finishes in one press', async ({ page, mockBackend }) => {
        const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
        mockBackend.setBuckets(connectionId, ['media']);
        mockBackend.seedUnfinishedUploads(connectionId, 'media', []);
        mockBackend.seedSizeChunks(connectionId, 'media', [
            { bytes: 1_048_576, objects: 3 },
            { bytes: 2_097_152, objects: 2, last: true },
        ]);

        await page.goto(`/maintenance?connection=${connectionId}&features=MAINTENANCE`);
        // The card lists the buckets the upload check found, so it appears only after it has run.
        const row = page.locator(`${sel.maintenanceSizeRow}[data-bucket="media"]`);
        await expect(row).toBeVisible();
        await expect(row.locator(sel.maintenanceSizeAction)).toHaveText(/Measure/);

        await row.locator(sel.maintenanceSizeAction).click();
        await expect(row.locator(sel.maintenanceSizeObjects)).toHaveText('5 objects');
        await expect.soft(row.locator(sel.maintenanceSizeBytes)).toHaveText(filesize(1_048_576 + 2_097_152));
        await expect.soft(row.locator(sel.maintenanceSizeBytes)).not.toContainText('counted so far');
        await expect.soft(row.locator(sel.maintenanceSizeAction)).toHaveText(/Re-measure/);
    });

    test('stops between chunks, keeping what the in-flight chunk counted, and continues from there',
        async ({ page, mockBackend }) => {
            const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
            mockBackend.setBuckets(connectionId, ['media']);
            mockBackend.seedUnfinishedUploads(connectionId, 'media', []);
            mockBackend.seedSizeChunks(connectionId, 'media', [
                { bytes: 1_000, objects: 1 },
                { bytes: 2_000, objects: 2 },
                { bytes: 4_000, objects: 4, last: true },
            ]);

            // Hold chunk 2 (the request carrying continuationToken=1) until this test lets it go.
            // Same mechanism upload-cancel-confirm.spec.ts uses to hold a panel mid-upload.
            let release: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            await page.route(/\/object\/bucket\/size\?.*continuationToken=1/, async route => {
                await held;
                await route.fallback();
            });

            await page.goto(`/maintenance?connection=${connectionId}&features=MAINTENANCE`);
            const row = page.locator(`${sel.maintenanceSizeRow}[data-bucket="media"]`);
            await row.locator(sel.maintenanceSizeAction).click();

            // Wait for chunk 1 to LAND before pressing Stop. Stop appears synchronously with the
            // click on Measure, so pressing it immediately would set the latch before chunk 1
            // answered and the press would end one chunk early -- the assertions below would then
            // be about a different run.
            await expect(row.locator(sel.maintenanceSizeObjects)).toHaveText('1 object');
            await expect(row.locator(sel.maintenanceSizeStop)).toBeVisible();
            await row.locator(sel.maintenanceSizeStop).click();
            release!();

            // Chunks 1 and 2 are both counted, chunk 3 was never asked for, and the row offers
            // Continue.
            await expect(row.locator(sel.maintenanceSizeObjects)).toHaveText('3 objects');
            await expect.soft(row.locator(sel.maintenanceSizeBytes)).toContainText('counted so far');
            await expect.soft(row.locator(sel.maintenanceSizeAction)).toHaveText(/Continue/);

            await row.locator(sel.maintenanceSizeAction).click();
            // Continue ADDS chunk 3 to what was already counted rather than restarting.
            await expect(row.locator(sel.maintenanceSizeObjects)).toHaveText('7 objects');
            await expect.soft(row.locator(sel.maintenanceSizeBytes)).not.toContainText('counted so far');
            await expect.soft(row.locator(sel.maintenanceSizeAction)).toHaveText(/Re-measure/);
        });

    // The CloudWatch route (`seedBucketMetrics`) is only ever seeded here — see O5 in the
    // maintenance-bucket-size review. Read CloudWatch is offered only on an AWS-shaped
    // connection (`isAwsConnection`), so this test's connection has a blank endpoint rather
    // than CONNECTION's `s3.example.com`.
    test('reads CloudWatch\'s own figure and shows it with the CloudWatch source label', async ({ page, mockBackend }) => {
        const connectionId = mockBackend.seedConnection({ ...CONNECTION, serviceEndpoint: '' }).connectionId!;
        mockBackend.setBuckets(connectionId, ['media']);
        mockBackend.seedUnfinishedUploads(connectionId, 'media', []);
        mockBackend.seedBucketMetrics(connectionId, 'media', {
            bytes: 4_660_224_922_091, objects: 1_481_002, reportedAt: '2026-09-20T00:00:00.000Z',
        });

        await page.goto(`/maintenance?connection=${connectionId}&features=MAINTENANCE`);
        const row = page.locator(`${sel.maintenanceSizeRow}[data-bucket="media"]`);
        await expect(row).toBeVisible();
        await expect(row.locator(sel.maintenanceSizeMetrics)).toBeVisible();

        await row.locator(sel.maintenanceSizeMetrics).click();

        await expect(row.locator(sel.maintenanceSizeObjects)).toHaveText('1,481,002 objects');
        await expect.soft(row.locator(sel.maintenanceSizeBytes)).toHaveText(filesize(4_660_224_922_091));
        await expect.soft(row.locator(sel.maintenanceSizeBytes)).not.toContainText('counted so far');
        await expect.soft(row.locator(sel.maintenanceSizeSource)).toContainText('reported by CloudWatch');
        await expect.soft(row.locator(sel.maintenanceSizeExact)).toBeVisible();
        await expect.soft(row.locator(sel.maintenanceSizeMetrics)).toBeHidden();
    });
});
