import { test, expect } from '../fixtures/extension';
import { sel } from '../helpers/selectors';
import { resetBucketWith } from '../helpers/s3';

/**
 * Browser Back/Forward through the Explorer's folder navigation.
 *
 * The unit suite can only prove the component reacts to a stubbed queryParamMap.
 * What it cannot prove is the premise: that Angular's router emits that stream on a
 * real popstate, and that the component is reused rather than rebuilt when only the
 * query params change. Both are what made the pushed history entries inert before —
 * so this has to run against the real router in a real browser.
 */
test.describe('Explorer view — browser history', () => {
    test.beforeEach(async ({ s3 }) => {
        await resetBucketWith(s3, [
            'reports/2026/q1.txt',
            'reports/notes.txt',
            'root.txt',
        ]);
    });

    test('Back and Forward walk the folder navigation', async ({ extensionPage, openSeededExplorerView }) => {
        await openSeededExplorerView();

        // Bucket root.
        await expect(extensionPage.locator(sel.feRow('root.txt'))).toBeVisible();

        await extensionPage.locator(sel.feRow('reports')).dblclick();
        await expect(extensionPage.locator(sel.feRow('notes.txt'))).toBeVisible();
        await expect(extensionPage).toHaveURL(/[?&]path=reports/);
        // The breadcrumb reads the same nav state, so it must move with the list.
        await expect.soft(extensionPage.locator(sel.feBreadcrumb)).toContainText('reports');

        await extensionPage.locator(sel.feRow('2026')).dblclick();
        await expect(extensionPage.locator(sel.feRow('q1.txt'))).toBeVisible();

        // Back to reports/ — the file list, not just the URL, has to move.
        await extensionPage.goBack();
        await expect(extensionPage.locator(sel.feRow('notes.txt'))).toBeVisible();
        await expect(extensionPage.locator(sel.feRow('q1.txt'))).toHaveCount(0);

        // Back again to the bucket root, where the param is dropped entirely.
        await extensionPage.goBack();
        await expect(extensionPage.locator(sel.feRow('root.txt'))).toBeVisible();
        await expect(extensionPage.locator(sel.feRow('notes.txt'))).toHaveCount(0);
        await expect.soft(extensionPage.locator(sel.feBreadcrumb)).not.toContainText('reports');

        // Forward retraces it.
        await extensionPage.goForward();
        await expect(extensionPage.locator(sel.feRow('notes.txt'))).toBeVisible();
        await expect(extensionPage.locator(sel.feRow('root.txt'))).toHaveCount(0);
    });

});

// Deliberately not covered here: that the initial restore uses replaceUrl and adds no
// history step. A pushed entry would show the bucket root, which renders identically to
// the entry before it, so no DOM assertion at this depth can tell push from replace —
// a test here would pass either way. file-explorer.component.spec.ts asserts the
// router's `replaceUrl: true` argument directly instead, which does discriminate.
