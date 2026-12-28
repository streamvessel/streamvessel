import { test, expect, MOCK_CONNECTION } from '../../fixtures/web';
import { sel, rowByName } from '../../helpers/selectors';

const CONNECTION = { ...MOCK_CONNECTION, connectionName: 'exposure-cloud' };

// MAINTENANCE is on in environment.ts as of 2026-09-25, so the web dev server needs no override.
// Every page.goto below keeps `&features=MAINTENANCE` regardless, stating this spec's own
// precondition rather than inheriting the default — and that is also what keeps it off any
// override persisting from an earlier navigation: FeaturesService resolves it once per app boot,
// from the URL if one is present at all, and a fresh page.goto is a fresh boot each time (see
// e2e/specs/web/maintenance.spec.ts, which documents the same requirement for its sibling
// feature).
test.describe('web bucket exposure (mocked backend)', () => {
    test('a public and a private bucket get distinct readings, and the Connections list shows the chip',
        async ({ page, mockBackend }) => {
            const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
            mockBackend.setBuckets(connectionId, ['public-bucket', 'private-bucket']);
            mockBackend.seedExposure(connectionId, {
                bucket: 'public-bucket', listing: 'public', objects: 'private',
                checkedAt: '2026-09-20T00:00:00Z',
            });
            mockBackend.seedExposure(connectionId, {
                bucket: 'private-bucket', listing: 'private', objects: 'private',
                checkedAt: '2026-09-20T00:00:00Z',
            });

            // The page never probes on open (design §10) — Check exposure is what runs it, with
            // no limit, over every bucket the connection has.
            await page.goto(`/maintenance?connection=${connectionId}&features=MAINTENANCE`);
            await expect(page.locator(sel.maintenancePage)).toBeVisible();
            await page.locator(sel.maintenanceExposureCheck).click();

            // The detail panel shows the selected bucket's readings; the check covered both, and
            // the list ranks the public one first and badges it.
            const publicItem = page.locator(`${sel.maintenanceBucketRow}[data-bucket="public-bucket"]`);
            await expect(publicItem).toContainText('Public');
            await expect(page.locator(sel.maintenanceBucketRow).first()).toHaveAttribute('data-bucket', 'public-bucket');

            await publicItem.click();
            const publicRow = page.locator(`${sel.maintenanceExposureRow}[data-bucket="public-bucket"]`);
            await expect(publicRow.locator(sel.maintenanceExposureListing)).toContainText('Anyone can read');

            await page.locator(`${sel.maintenanceBucketRow}[data-bucket="private-bucket"]`).click();
            await expect(page.locator(sel.maintenanceExposureRow)).toHaveCount(1);
            const privateRow = page.locator(`${sel.maintenanceExposureRow}[data-bucket="private-bucket"]`);
            await expect(privateRow.locator(sel.maintenanceExposureListing)).toContainText('Only your keys');
            await expect(privateRow.locator(sel.maintenanceExposureObjects)).toContainText('Only your keys');

            // The Connections list reads the store record the check just wrote: one of the two
            // buckets is public, so the chip carries "1 of 2" — both counts, not just the flag.
            await page.goto('/s3-connections?features=MAINTENANCE');
            const badge = page.locator(rowByName(CONNECTION.connectionName)).locator(sel.connectionRowExposureBadge);
            await expect(badge).toBeVisible();
            await expect(badge).toHaveText('1');
            await expect(badge).toHaveAttribute('aria-label', '1 of 2 buckets can be read by anyone');
        });

    test('a backend without the endpoints reads as not available yet, and the Connections list shows no chip',
        async ({ page, mockBackend }) => {
            const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
            mockBackend.setBuckets(connectionId, ['public-bucket', 'private-bucket']);
            mockBackend.maintenanceEndpoints = false;

            // The mock withholds every maintenance endpoint at once. The upload check's failure
            // leaves no bucket list, but the exposure check is still offered for the connection.
            await page.goto(`/maintenance?connection=${connectionId}&features=MAINTENANCE`);
            await expect(page.locator(sel.maintenanceFailure)).toContainText('Not available for cloud connections yet');
            await page.locator(sel.maintenanceExposureCheck).click();

            await expect(page.locator(sel.maintenanceExposureFailure)).toContainText('This connection could not be checked');
            await expect(page.locator(sel.maintenanceExposureRow)).toHaveCount(0);

            await page.goto('/s3-connections?features=MAINTENANCE');
            await expect(page.locator(rowByName(CONNECTION.connectionName)).locator(sel.connectionRowExposureBadge)).toHaveCount(0);
        });
});
