import { test, expect, MOCK_CONNECTION } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';

const CONNECTION = { ...MOCK_CONNECTION, connectionName: 'maintenance-cloud' };
const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();

// The web mock is the only place a twelve-day-old upload can be produced, so the age logic gets
// its end-to-end coverage here rather than against MiniStack.
//
// MAINTENANCE is on in environment.ts as of 2026-09-25, so the web dev server this runs against
// needs no override. Every page.goto below keeps `&features=MAINTENANCE` anyway, so the spec
// states its own precondition instead of inheriting a default that has now moved twice: were the
// flag withheld again, these tests would still describe the feature rather than silently testing
// its absence. The param is also why they never lean on an override persisting from an earlier
// navigation (docs/feature-flags.md): FeaturesService resolves it once per app boot, from the URL
// if it carries a `features` param at all, and falls back to sessionStorage only when the param is
// entirely absent. A page.goto is a fresh boot each time.
test.describe('web Maintenance (mocked backend)', () => {
    test('lists, filters, measures and aborts unfinished uploads, and the Connections list shows the count',
        async ({ page, mockBackend }) => {
            const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
            mockBackend.setBuckets(connectionId, ['media', 'archive']);
            mockBackend.seedUnfinishedUploads(connectionId, 'media', [
                { bucket: 'media', key: 'videos/keynote.mp4', uploadId: 'u-old', initiated: daysAgo(12), parts: { partCount: 41, bytes: 1_342_177_280 } },
                { bucket: 'media', key: 'raw/b-roll.mov', uploadId: 'u-new', initiated: daysAgo(2), parts: { partCount: 7, bytes: 7_340_032 } },
            ]);
            mockBackend.seedUnfinishedUploads(connectionId, 'archive', []);

            await page.goto(`/maintenance?connection=${connectionId}&features=MAINTENANCE`);
            await expect(page.locator(sel.maintenancePage)).toBeVisible();
            await expect(page.locator(sel.unfinishedUploadRow)).toHaveCount(2);
            await expect.soft(page.locator(sel.maintenanceTileTotal)).toHaveText('2');
            await expect.soft(page.locator(sel.maintenanceTileStale)).toHaveText('1');
            // The one-shot `?connection=` is erased (queryParamsHandling: 'merge' keeps
            // `features` alongside it), so the URL is `/maintenance` or `/maintenance?...`
            // with no `connection=` left in it, never asserted as bare `/maintenance`.
            await expect.soft(page).toHaveURL(/\/maintenance(\?|$)/);
            expect.soft(page.url()).not.toContain('connection=');
            await expect.soft(page.locator(sel.maintenanceBucketRow)).toHaveCount(2);

            // The filter is a view over what was fetched.
            await page.locator(sel.unfinishedFilter).getByText(/Older than 7 days/).click();
            await expect(page.locator(sel.unfinishedUploadRow)).toHaveCount(1);
            await page.locator(sel.unfinishedFilter).getByText(/^All/).click();

            // Measure reads the parts on demand.
            await page.locator(sel.unfinishedUploadRow).nth(1).locator(sel.unfinishedMeasure).click();
            await expect(page.locator(sel.unfinishedUploadRow).nth(1)).toContainText('7.34 MB');

            // Abort all older than 7 days: the confirm names the key, accept removes the row.
            await page.locator(sel.unfinishedAbortStale).click();
            await expect(page.locator(sel.confirmDialog)).toContainText('videos/keynote.mp4');
            await page.locator(sel.confirmDialogAccept).click();
            await expect(page.locator(sel.unfinishedUploadRow)).toHaveCount(1);
            expect(mockBackend.abortedUploads).toEqual(['u-old']);

            // The Connections list reads the stored result: one upload left, none stale, no badge.
            await page.goto('/s3-connections?features=MAINTENANCE');
            await expect(page.locator(sel.connectionRowMaintenance)).toBeVisible();
            await expect(page.locator(sel.connectionRowMaintenanceBadge)).toHaveCount(0);
        });

    test('the banner and the badge carry a stale count until Later, and Review opens the connection',
        async ({ page, mockBackend }) => {
            const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
            mockBackend.setBuckets(connectionId, ['media']);
            mockBackend.seedUnfinishedUploads(connectionId, 'media', [
                { bucket: 'media', key: 'a.bin', uploadId: 'u-1', initiated: daysAgo(9) },
                { bucket: 'media', key: 'b.bin', uploadId: 'u-2', initiated: daysAgo(8) },
            ]);
            await page.goto(`/maintenance?connection=${connectionId}&features=MAINTENANCE`);
            await expect(page.locator(sel.unfinishedUploadRow)).toHaveCount(2);

            await page.goto('/s3-connections?features=MAINTENANCE');
            await expect(page.locator(sel.connectionRowMaintenanceBadge)).toHaveText('2');
            await expect(page.locator(sel.maintenanceBanner)).toContainText('2 of them are older than 7 days');

            // Review opens the page on the connection the banner counted, and leaves the
            // banner standing: only Later dismisses it.
            await page.locator(sel.maintenanceBannerReview).click();
            await expect(page).toHaveURL(/\/maintenance(\?|$)/);
            await expect(page.locator(sel.maintenancePage)).toBeVisible();
            await expect(page.locator(sel.unfinishedUploadRow)).toHaveCount(2);

            await page.goto('/s3-connections?features=MAINTENANCE');
            await expect(page.locator(sel.maintenanceBanner)).toBeVisible();

            await page.locator(sel.maintenanceBannerLater).click();
            await expect(page.locator(sel.maintenanceBanner)).toBeHidden();

            await page.locator(sel.connectionRowMaintenance).click();
            await expect(page.locator(sel.maintenancePage)).toBeVisible();
            await expect(page.locator(sel.unfinishedUploadRow)).toHaveCount(2);
        });

    test('a backend without the endpoints reads as not available yet, once, not per bucket',
        async ({ page, mockBackend }) => {
            const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
            mockBackend.setBuckets(connectionId, ['media', 'archive', 'logs']);
            mockBackend.maintenanceEndpoints = false;

            await page.goto(`/maintenance?connection=${connectionId}&features=MAINTENANCE`);

            await expect(page.locator(sel.maintenanceFailure)).toContainText('Not available for cloud connections yet');
            await expect(page.locator(sel.maintenanceBucketRow)).toHaveCount(0);
        });
});
