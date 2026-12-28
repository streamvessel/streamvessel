import { test, expect, MOCK_BUCKET, MOCK_CONNECTION } from '../../fixtures/web';
import { openSearch, runQuery } from '../../helpers/bucket-search';
import { sel, searchResultRow } from '../../helpers/selectors';

// The cloud scan path had no end-to-end coverage at all. Extension mode reaches
// S3 through the AWS SDK, so every other bucket-search spec exercises the *other*
// branch of the dispatcher; this one pins the web branch — that search reads the
// recursive backend listing, and that a response carrying no continuation token
// can never raise the cost prompt.
const CONNECTION = { ...MOCK_CONNECTION, connectionName: 'web-bucket-search' };

const INVOICE = { key: 'invoices/2026/invoice-01.pdf', size: 11 };
const TEMPLATE = { key: 'invoices/templates/invoice-template.docx', size: 22 };
const REPORT = { key: 'reports/report-q1.pdf', size: 33 };

test.describe('web bucket search (mocked backend)', () => {
    test('matches across the whole keyspace and never raises the cost prompt', async ({ page, mockBackend }) => {
        const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
        // Two different backend routes: the delimiter listing renders the explorer
        // behind the dialog (the root holds only folders), the recursive one answers
        // the search itself.
        mockBackend.seedBucketKeys(connectionId, MOCK_BUCKET, [INVOICE, TEMPLATE, REPORT, 'media/']);

        await page.goto(`/s3-explorer/${connectionId}`);
        await expect(page.locator(sel.explorerTree)).toBeVisible({ timeout: 10_000 });

        await openSearch(page);
        await runQuery(page, 'invoice');

        // Matches live two and three folders deep — a delimiter listing of the root
        // would have surfaced neither, so this only passes if the recursive route ran.
        await expect(page.locator(searchResultRow(INVOICE.key))).toBeVisible();
        await expect(page.locator(searchResultRow(TEMPLATE.key))).toBeVisible();
        await expect(page.locator(searchResultRow(REPORT.key))).toBeHidden();
        await expect(page.locator(sel.searchCostBanner)).toBeHidden();
    });
});
