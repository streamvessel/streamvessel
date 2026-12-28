import { test, expect } from '../fixtures/extension';
import { clearBucket, listKeys, seedBucket } from '../helpers/s3';
import { sel } from '../helpers/selectors';

test.describe('Explorer paste lands its rows (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
    });

    // The pane now splices each per-object change instead of re-listing, so this asserts
    // the rows on screen; explorer-clipboard.spec.ts only checks what reached S3.
    test('a three-file paste shows all three rows in the destination', async ({
        extensionPage, openSeededExplorerView, s3,
    }) => {
        await seedBucket(s3, ['x.txt', 'y.txt', 'z.txt', 'out/.placeholder']);
        await openSeededExplorerView();

        await extensionPage.locator(sel.feRowCheckbox('x.txt')).click();
        await extensionPage.locator(sel.feRowCheckbox('y.txt')).click();
        await extensionPage.locator(sel.feRowCheckbox('z.txt')).click();
        await extensionPage.locator(`${sel.feActionCopy} button`).click();

        await extensionPage.locator(sel.feRow('out')).dblclick();
        await extensionPage.locator(`${sel.feActionPaste} button`).click();

        await expect.poll(() => listKeys(s3), { timeout: 20_000 }).toEqual([
            'out/.placeholder', 'out/x.txt', 'out/y.txt', 'out/z.txt', 'x.txt', 'y.txt', 'z.txt',
        ]);

        await expect.soft(extensionPage.locator(sel.feRow('x.txt'))).toBeVisible();
        await expect.soft(extensionPage.locator(sel.feRow('y.txt'))).toBeVisible();
        await expect.soft(extensionPage.locator(sel.feRow('z.txt'))).toBeVisible();
        // One row each: an upsert keyed on id, never an append per emitted change.
        await expect.soft(extensionPage.locator(sel.feRow('x.txt'))).toHaveCount(1);
    });
});
