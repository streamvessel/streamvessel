import { test, expect } from '../../fixtures/web';
import { sel, searchResultRow } from '../../helpers/selectors';
import { SEED_KEYS, openSearch, runQuery } from '../../helpers/bucket-search';

// Bucket search over far more keys than SEED_KEYS. The scoped-connection case needs a
// real bucket: it is the search at the end of scoped-connection.spec.ts's first test.

test.describe('Bucket search at scale (web, mocked backend)', () => {
    /**
     * Everything that needs a bulk result set, off ONE seed.
     *
     * 1100 rows is what triggers the PrimeNG wrapper-inflation bug (primefaces/primeng issues 19154 and 5431
     * family): the .p-virtualscroller is sized to total virtual height (~34000px), and unless
     * .p-datatable-table-container is clipped it grows too, pushing the dialog into a giant
     * scroll viewport. 1100 x 34px also leaves scrollTop = 5000 comfortably mid-list
     * and keeps a scrollbar engaged, which the header-alignment reading needs.
     *
     * 1100 is also past one 1000-entry page, so the search must follow the token.
     *
     * The scroll goes LAST: it moves the render window the three readings above take.
     */
    test('a bulk result set stays bounded, survives Refresh, aligns its header, and scrolls', async ({ page, openSeeded, mockBackend }) => {
        // Longer than the 30s waits below, so they report first.
        test.setTimeout(90_000);
        mockBackend.seededKeys = [
            ...SEED_KEYS,
            ...Array.from({ length: 1100 }, (_, i) => `archive/log-${String(i).padStart(5, '0')}.log`),
        ];
        await openSeeded();
        await openSearch(page);
        await runQuery(page, 'log');

        const rows = page.locator('.results-row[data-testid^="search-result-row-"]');
        await rows.first().waitFor({ state: 'visible', timeout: 30_000 });
        // All 1100: the second page was read.
        await expect.soft(page.locator(sel.searchMeta)).toContainText('1100 matches', { timeout: 30_000 });

        // 1. The wrapper must be capped, not inflated to 34000+.
        const m = await page.evaluate(() => {
            const wrapper = document.querySelector('.search-dialog-body .results-table') as HTMLElement | null;
            const dialogContent = document.querySelector('.p-dialog-content') as HTMLElement | null;
            return {
                wrapperClientHeight: wrapper?.clientHeight ?? null,
                dialogScrollHeight: dialogContent?.scrollHeight ?? null,
                dialogClientHeight: dialogContent?.clientHeight ?? null,
            };
        });
        expect.soft(m.wrapperClientHeight ?? 99999).toBeLessThan(1500);
        expect.soft(m.dialogScrollHeight ?? 99999).toBeLessThan((m.dialogClientHeight ?? 0) + 200);

        // 2. Refresh rebuilds the table without emptying the render window.
        expect.soft(await rows.count(), 'first Find must fill the viewport').toBeGreaterThan(5);
        await page.locator(sel.searchRefresh).click();
        await rows.first().waitFor({ state: 'visible', timeout: 30_000 });
        expect.soft(await rows.count(), 'Refresh must not empty the render window').toBeGreaterThan(5);

        // 3. Header and row grids agree.
        const align = await page.evaluate(() => {
            const header = document.querySelector('.results-header') as HTMLElement | null;
            const firstRow = document.querySelector('.results-row[data-testid^="search-result-row-"]') as HTMLElement | null;
            if (!header || !firstRow) return null;
            const h = (header.children[0] as HTMLElement).getBoundingClientRect();
            const r = (firstRow.children[0] as HTMLElement).getBoundingClientRect();
            return { headerLeft: h.left, headerRight: h.right, rowLeft: r.left, rowRight: r.right };
        });
        expect(align, 'header and first row must both be present').not.toBeNull();
        // Left edges align tightly — drift here means the grids disagree.
        expect.soft(Math.abs(align!.headerLeft - align!.rowLeft)).toBeLessThanOrEqual(2);
        // Right edges may drift by ~scrollbar-gutter width: rows live inside the
        // overflow:auto viewport that reserves scrollbar space, the header sits outside.
        expect.soft(Math.abs(align!.headerRight - align!.rowRight)).toBeLessThanOrEqual(20);

        // 4. Scrolling swaps the rendered window. Mutates what the readings above took.
        const firstBefore = await rows.first().evaluate(el => el.getAttribute('data-testid'));
        await page.evaluate(() => {
            const v = document.querySelector('cdk-virtual-scroll-viewport') as HTMLElement | null;
            if (v) v.scrollTop = 5000;
        });
        await expect.poll(async () =>
            rows.first().evaluate(el => el.getAttribute('data-testid')),
        ).not.toBe(firstBefore);
    });

    test('clicking a result scrolls a far-down file into the explorer viewport', async ({ page, openSeeded, mockBackend }) => {
        // A folder with far more files than fit in the virtual-scroll window, so the
        // target sits well past the rendered window once the folder is expanded.
        const files = Array.from({ length: 150 }, (_, i) => `archive/log-${String(i).padStart(3, '0')}.txt`);
        mockBackend.seededKeys = [...SEED_KEYS, ...files];
        await openSeeded();
        await openSearch(page);
        await runQuery(page, 'log-149');
        await page.locator(searchResultRow('archive/log-149.txt')).click();
        await expect(page.locator(sel.searchDialog)).toBeHidden();

        // The target row must render into the virtual-scroll window AND be scrolled
        // into the viewport — not left off-screen because the scroller didn't jump.
        const selected = page.locator('.p-treetable-tbody tr.p-treetable-row-selected');
        await expect(selected).toContainText('log-149.txt', { timeout: 5000 });
        await expect.poll(async () => selected.evaluate(el => {
            const r = el.getBoundingClientRect();
            return r.top >= 0 && r.bottom <= window.innerHeight;
        })).toBe(true);
    });
});
