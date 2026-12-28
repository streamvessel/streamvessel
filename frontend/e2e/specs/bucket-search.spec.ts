import { test, expect } from '../fixtures/extension';
import { clearBucket, seedBucket } from '../helpers/s3';
import { SELECTED_TREE_ROW, sel, searchResultRow, explorerRowByPath, explorerRowMenuByPath } from '../helpers/selectors';
import { SEED_KEYS, openSearch, runQuery } from '../helpers/bucket-search';
import { menuItem, sendHeldDelete } from '../helpers/explorer';

test.describe('Bucket search (extension mode, MiniStack backend)', () => {
    test.beforeEach(async ({ s3 }) => {
        await clearBucket(s3);
        await seedBucket(s3, SEED_KEYS);
    });

    // The pills themselves are drawn in bucket-search-dialog.component.spec.ts; this is the
    // hand-off from a folder's row menu to the dialog, scoped to that folder.
    test('a folder\'s Search opens the dialog on that folder', async ({ extensionPage, openSeeded }) => {
        await openSeeded();
        await extensionPage.locator(explorerRowMenuByPath('invoices')).dispatchEvent('click');
        const searchItem = extensionPage.locator(':is(.p-menu-item-link, .p-tieredmenu-item-link)').filter({ hasText: /^Search$/ });
        await expect(searchItem).toBeVisible();
        await searchItem.click();
        await expect(extensionPage.locator(sel.searchDialog)).toBeVisible();
        await expect(extensionPage.locator(sel.searchScopeCurrent)).toContainText('invoices/');
        await expect(extensionPage.locator(sel.searchScopeCurrent)).toHaveClass(/active/);
    });

    // Deletes readme.txt, NOT the three-levels-deep invoice key. readme.txt sits at
    // the bucket root, so it renders in the collapsed tree — the final assertion
    // would pass vacuously on a nested key whether or not the tree reloaded.
    test('deleting a result removes its row, and closing reloads the tree without it', async ({ extensionPage, openSeeded }) => {
        await openSeeded();
        await openSearch(extensionPage);
        await runQuery(extensionPage, 'readme');
        const row = extensionPage.locator(searchResultRow('readme.txt'));
        await expect(row).toBeVisible();

        await row.locator('[data-testid="search-row-kebab"]').click();
        await menuItem(extensionPage, 'Delete').click();
        await sendHeldDelete(extensionPage);

        // The row goes and the dialog stays — deleting must not dismiss the search.
        await expect(row).toHaveCount(0);
        await expect(extensionPage.locator(sel.searchDialog)).toBeVisible();

        // PrimeNG 21 fades the row menu out over 300 ms and keeps it above the dialog until then,
        // so an Escape pressed sooner goes to the menu, not the dialog.
        await expect(extensionPage.locator('.p-tieredmenu-overlay')).toHaveCount(0);
        await extensionPage.keyboard.press('Escape');
        await expect(extensionPage.locator(sel.searchDialog)).toBeHidden();
        await expect(extensionPage.locator('.p-treetable-tbody').getByText('readme.txt')).toHaveCount(0);
    });

    // One kebab click serves three concerns, in the order a user meets them: the menu
    // opens without locating, it sits next to the kebab, and picking an item hands
    // over to the share dialog and back. Splitting these paid for the same open three
    // times over.
    test('the result kebab opens a correctly placed menu, and its actions hand off and return',
        async ({ extensionPage, openSeeded }) => {
            await openSeeded();
            await openSearch(extensionPage);
            await runQuery(extensionPage, 'invoice');
            const row = extensionPage.locator(searchResultRow('invoices/2026/Q1/invoice-01.pdf'));
            await expect(row).toBeVisible();
            const kebab = row.locator('[data-testid="search-row-kebab"]');

            await kebab.click();

            // Opening the menu must not locate — the dialog stays put. Hard, not soft:
            // the geometry block below dereferences this element's boundingBox(), and
            // the action mask hides the dialog with `display: none` while leaving it
            // attached, which returns null.
            await expect(extensionPage.locator(sel.searchDialog)).toBeVisible();
            const items = extensionPage.locator(sel.menuItems);
            await expect.soft(items.filter({ hasText: 'Download' })).toBeVisible();
            await expect.soft(items.filter({ hasText: 'Share…' })).toBeVisible();
            await expect.soft(items.filter({ hasText: 'Delete' })).toBeVisible();
            // Create folder is excluded for search results.
            await expect.soft(items.filter({ hasText: /^Create folder$/ })).toHaveCount(0);

            // Guards appendTo="body": without it the menu still renders with the right
            // contents and only its geometry is wrong, so nothing else here would notice.
            const menu = extensionPage.locator('.p-tieredmenu').filter({ hasText: 'Download' });
            await expect(menu).toBeVisible();
            const kebabBox = (await kebab.boundingBox())!;
            const menuBox = (await menu.boundingBox())!;
            const dialogBox = (await extensionPage.locator(sel.searchDialog).boundingBox())!;
            expect.soft(menuBox.x).toBeLessThanOrEqual(dialogBox.x + dialogBox.width + 10);
            expect.soft(Math.abs(menuBox.x - kebabBox.x)).toBeLessThanOrEqual(150);
            expect.soft(menuBox.y).toBeGreaterThanOrEqual(kebabBox.y - 250);
            expect.soft(menuBox.y).toBeLessThanOrEqual(kebabBox.y + kebabBox.height + 150);

            // Hand-off last: it navigates away from the state the readings above take.
            await items.filter({ hasText: 'Share…' }).click();
            await expect(extensionPage.locator(sel.shareDialog)).toBeVisible();
            await expect(extensionPage.locator(sel.searchDialog)).toBeHidden();

            await extensionPage.locator('.p-dialog').filter({ has: extensionPage.locator(sel.shareDialog) }).locator('.p-dialog-close-button').first().click();
            await expect(extensionPage.locator(sel.searchDialog)).toBeVisible();
            await expect.soft(extensionPage.locator(sel.searchInput)).toHaveValue('invoice');
            await expect.soft(row).toBeVisible();
        });

    test('clicking a result selects + scrolls when target is within the virtual-scroll window', async ({ extensionPage, openSeeded }) => {
        // The common case: target already near the top, no scroll jump needed.
        // (The far-off case — where the scroller must jump — is covered by
        // specs/web/bucket-search-scale.spec.ts.)
        await openSeeded();
        await openSearch(extensionPage);
        // The dialog takes focus from PrimeNG's enter animation, which the unit specs turn off.
        await expect(extensionPage.locator(sel.searchInput)).toBeFocused();
        await runQuery(extensionPage, 'invoice-01');
        await extensionPage.locator(searchResultRow('invoices/2026/Q1/invoice-01.pdf')).click();
        await expect(extensionPage.locator(sel.searchDialog)).toBeHidden();
        const selected = extensionPage.locator(explorerRowByPath('invoices/2026/Q1/invoice-01.pdf'));
        await expect(selected).toHaveClass(SELECTED_TREE_ROW);
        await expect.poll(async () => selected.evaluate(el => {
            const r = el.getBoundingClientRect();
            return r.top >= 0 && r.bottom <= window.innerHeight;
        })).toBe(true);
    });
});
