import { test, expect, MOCK_BUCKET, MOCK_CONNECTION } from '../../fixtures/web';
import { openSearch, runQuery } from '../../helpers/bucket-search';
import { sel, searchResultRow } from '../../helpers/selectors';
import { openExplorerView } from '../../helpers/explorer';

// Clicking a search result in the Explorer view opens the result's folder and lands on
// the file: selected, current and on screen. The folder is long enough to scroll, and
// the search starts in a folder below it, so a cursor that lands on the folder just
// left (where going up lands) or stays at the top leaves the file out of sight.
const CONNECTION = { ...MOCK_CONNECTION, connectionName: 'web-search-locate' };

const FILLER = Array.from({ length: 200 }, (_, i) => `invoices/f-${String(i).padStart(3, '0')}.pdf`);
const TARGET = { key: 'invoices/zz-invoice-01.pdf', size: 11 };

test('a search result opens its folder in the Explorer and lands on the file', async ({ page, mockBackend }) => {
    const connectionId = mockBackend.seedConnection(CONNECTION).connectionId!;
    mockBackend.seedBucketKeys(connectionId, MOCK_BUCKET, ['invoices/archive/', ...FILLER, TARGET]);

    await page.goto(`/s3-explorer/${connectionId}?path=invoices%2Farchive%2F`);
    await openExplorerView(page);
    await expect(page.locator(sel.feBreadcrumb)).toContainText('archive', { timeout: 10_000 });

    // The search is scoped to the folder on screen; widen it to the bucket.
    await openSearch(page);
    await page.locator(sel.searchScopeEntire).click();
    await runQuery(page, 'zz-invoice');
    await page.locator(searchResultRow(TARGET.key)).click();
    await expect(page.locator(sel.searchDialog)).toBeHidden();

    await expect(page.locator(sel.feBreadcrumb)).not.toContainText('archive');
    const row = page.locator(sel.feFileList).locator(sel.feRow('zz-invoice-01.pdf'));
    await expect(row).toHaveAttribute('aria-selected', 'true');
    await expect(row).toHaveClass(/is-current/);
    await expect(row).toBeInViewport();
});
