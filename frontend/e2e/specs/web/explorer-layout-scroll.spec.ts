import { type Page } from '@playwright/test';
import { test, expect } from '../../fixtures/web';
import { DESKTOP_VIEWPORT, PHONE_VIEWPORT } from '../../fixtures/constants';
import { sel } from '../../helpers/selectors';
import { VIEWS, type View } from '../../helpers/explorer-views';
import { dragColumnResizer } from '../../helpers/explorer';
import type { WebOpenSeeded } from '../../fixtures/web';

// Layout degradations reported on the "UI degradation" board:
//
//   1. the per-row actions (kebab) button sits flush against the list's own
//      vertical scrollbar, with no separation;
//   2. the explorer leaks a *window*-level scrollbar. Window scrolling is not
//      banned app-wide — other pages still grow and scroll normally — but an
//      explorer must derive its own height so it never causes the overflow;
//   3. the per-row actions column is declared narrower than the icon it holds,
//      so PrimeNG's `overflow: hidden` on resizable cells slices the glyph away
//      and the row reads as having no menu at all.
//
// Both views are held to (2): the board screenshotted the tree-table, but the
// two-pane Explorer shares the same shell and leaks the same window scrollbar.
// Both views reserve the row-action gutter; the full width sweep remains on the
// tree-table because it is the view that crosses the phone breakpoint. All three
// are pure geometry, so they are only observable in a real
// browser with real layout — no Karma component spec can see them.

// Enough rows to overflow any plausible viewport, so the list's inner scroller
// is genuinely engaged and — if the shell leaks — the window scrolls too.
const SEED_KEYS = Array.from({ length: 60 }, (_, i) => `file-${String(i).padStart(3, '0')}.txt`);

// Minimum breathing room between an interactive control and the scrollbar
// gutter it sits next to. Below this the two read as one merged control, which
// is the reported defect.
const MIN_CONTROL_TO_SCROLLBAR_GAP_PX = 8;

// 991px is the layout breakpoint (assets/layout/styles/layout/_responsive.scss):
// below it the sidebar is hidden and `.layout-main-container` loses its
// margin-left and changes padding. Heights must hold on both sides of it, and
// across a resize that crosses it.
const DESKTOP = DESKTOP_VIEWPORT;
const PHONE = PHONE_VIEWPORT;

// The kebab sweep varies width only — the defect it guards is horizontal, so a
// single height keeps every reading comparable. 900 is tall enough that the 60
// seeded rows overflow at every swept width, which matters: the engaged vertical
// scrollbar narrows the clip box the icon is measured against, and that is what
// took the 320px reading from 20/21px to 18/21px on the unfixed mobile column.
const KEBAB_SWEEP_HEIGHT = 900;

// Both sides of the 768px layout breakpoint, where the tree-table swaps column
// sets, plus the boundary pair itself — a breakpoint written `768px` rather than
// `767.98px` would move the swap by one pixel and only that pair would notice.
// 320 is the narrowest phone in circulation and the tightest case for the mobile
// set; 840 is the TABLE width (not viewport) below which the desktop set's
// declared widths stop summing under 100%, so it brackets the point where the
// browser starts squeezing the percentage columns; 991 is the sidebar
// breakpoint; 1920 is the width the bug was reported at. The rest — 360, 600,
// 1440 — are deliberate samples inside each regime rather than boundaries, so
// that a future column change that misbehaves mid-range is not missed.
const TREE_TABLE_KEBAB_WIDTHS = [320, 360, 390, 600, 767, 768, 800, 840, 991, 1280, 1440, 1920];

// Widen the actions column, then walk it back down past where it started so the
// last steps must be refused by the floor.
const [TREE_TABLE, TWO_PANE] = VIEWS;

const TREE_TABLE_ROW_MENU = '[data-testid^="explorer-row-menu-"]';

async function openView(page: Page, view: View, openSeeded: WebOpenSeeded): Promise<void> {
    await openSeeded();
    await view.activate(page);
    await expect(page.locator(view.readyRow).first()).toBeVisible({ timeout: 15_000 });
}

async function documentOverflowPx(page: Page): Promise<number> {
    return page.evaluate(() => {
        const el = document.scrollingElement as HTMLElement;
        return el.scrollHeight - el.clientHeight;
    });
}

// How far the bottom of the view's list sits above the bottom of `.layout-main`,
// plus the list's own height. "No window scrollbar" is trivially satisfied by a
// view that collapsed to a thin strip, so height must be asserted separately or
// a collapse reads as a pass.
async function fillMetrics(page: Page, view: View) {
    return page.evaluate(({ host }) => {
        const main = document.querySelector('.layout-main');
        const list = document.querySelector(host);
        if (!main || !list) return null;
        const mainRect = main.getBoundingClientRect();
        const listRect = list.getBoundingClientRect();
        return {
            gapBelowPx: mainRect.bottom - listRect.bottom,
            listHeightPx: listRect.height,
            mainHeightPx: mainRect.height,
        };
    }, { host: view.host });
}

// Pushes every genuinely user-scrollable horizontal scroller inside the view to
// its far right. On a narrow viewport the table can be wider than its pane, which
// leaves the actions column simply off-view — that is ordinary horizontal
// scrolling, not a clipped or crowded button, and scrolling to the end is what
// puts that column flush against the vertical scrollbar the tests below measure
// against.
//
// `auto`/`scroll` only, deliberately. `scrollLeft` is settable on an
// `overflow: hidden` box too — it is a scroll container, just not one a user can
// scroll — and PrimeNG leaves plenty of those in the tree (every cell under
// `.p-treetable-resizable`, every `.p-button`, and a `p-hidden-accessible` span
// per checkbox). Scrolling those would reveal content no user can reach and turn
// a real defect into a passing measurement.
async function parkHorizontalScrollers(page: Page, host: string): Promise<void> {
    await page.evaluate((hostSel) => {
        const root = document.querySelector(hostSel);
        if (!root) return;
        for (const el of Array.from(root.querySelectorAll('*')) as HTMLElement[]) {
            const overflowX = getComputedStyle(el).overflowX;
            if (overflowX !== 'auto' && overflowX !== 'scroll') continue;
            if (el.scrollWidth > el.clientWidth + 1) el.scrollLeft = el.scrollWidth;
        }
    }, host);
}

// Resolves the element that actually scrolls inside the view, rather than
// hard-coding a PrimeNG class name that differs between p-table and p-treeTable.
async function scrollbarGeometry(page: Page) {
    await parkHorizontalScrollers(page, TREE_TABLE.host);
    return page.evaluate(({ host, rowMenu }) => {
        const root = document.querySelector(host);
        if (!root) return null;
        const descendants = Array.from(root.querySelectorAll('*')) as HTMLElement[];
        const menu = document.querySelector(rowMenu) as HTMLElement | null;
        if (!menu) return null;
        const scroller = descendants.find(el => {
            const overflowY = getComputedStyle(el).overflowY;
            // Sub-pixel rounding can leave a 1px difference that yields no usable
            // scrollbar; beyond that is a real scroll.
            return (overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 1;
        });
        // Null rather than a gap measured off a non-scrolling box: with no engaged
        // scrollbar there is nothing to crowd. Both callers hard-assert non-null.
        if (!scroller) return null;
        const rect = scroller.getBoundingClientRect();
        return {
            // clientWidth excludes the scrollbar gutter, so this is the exact
            // inner edge of the scrollbar — the boundary the button must clear.
            gap: rect.left + scroller.clientWidth - menu.getBoundingClientRect().right,
            scrollbarWidthPx: scroller.offsetWidth - scroller.clientWidth,
        };
    }, { host: TREE_TABLE.host, rowMenu: TREE_TABLE_ROW_MENU });
}

// How much of the kebab glyph survives the clip boxes of its ancestors.
//
// A column narrower than the icon it holds does not push that icon out of the
// table where it would be noticed: PrimeNG's resizable-column CSS puts
// `overflow: hidden` on every cell, so the glyph is silently sliced away and the
// row simply looks like it has no menu at all. The button keeps its place in the
// DOM and stays clickable throughout, which is why every spec that clicks one
// passes against a column too narrow to show it.
async function rowMenuIconClipping(page: Page) {
    await parkHorizontalScrollers(page, TREE_TABLE.host);
    return page.evaluate((rowMenu) => {
        const icon = document.querySelector(`${rowMenu} i`) as HTMLElement | null;
        if (!icon) return null;
        const box = icon.getBoundingClientRect();

        let clipLeft = -Infinity;
        let clipRight = Infinity;
        for (let el = icon.parentElement; el; el = el.parentElement) {
            if (getComputedStyle(el).overflowX === 'visible') continue;
            // clientLeft/clientWidth describe the padding box interior, which is
            // exactly what `overflow` clips against — borders and any scrollbar
            // gutter excluded.
            const rect = el.getBoundingClientRect();
            clipLeft = Math.max(clipLeft, rect.left + el.clientLeft);
            clipRight = Math.min(clipRight, rect.left + el.clientLeft + el.clientWidth);
        }

        return {
            iconWidthPx: box.width,
            visibleWidthPx: Math.max(0, Math.min(box.right, clipRight) - Math.max(box.left, clipLeft)),
        };
    }, TREE_TABLE_ROW_MENU);
}

// Retries rowMenuIconClipping briefly instead of trusting the first reading. A
// viewport resize re-runs getColumns(), resets the virtual scroller's item size
// and trips PrimeNG's debounced ResizeObserver, so the row can be mid-re-render
// for a frame or two — and a single early reading would report a momentarily
// absent icon as a layout defect. Returns null if it never settles, so the caller
// can record that width and keep sweeping rather than abort the whole run.
async function settledIconClipping(page: Page) {
    for (let attempt = 0; attempt < 25; attempt++) {
        const clipping = await rowMenuIconClipping(page);
        if (clipping) return clipping;
        // eslint-disable-next-line playwright/no-wait-for-timeout -- backoff in a retry loop that returns null rather than throwing
        await page.waitForTimeout(200);
    }
    return null;
}

// Uniform-length names leave the widest in every window, so the test would pass vacuously.
const WIDENING_SEED_KEYS = Array.from({ length: 150 }, (_, i) =>
    `${String(i).padStart(3, '0')}-${'n'.repeat(3 + i)}.txt`);

// WIDENING_SEED_KEYS cannot show what happens when the measured window holds a
// long name: its names lengthen in key order, so the first window — the one the
// widths are derived from — holds the shortest ones. Here every name is long.
const LONG_NAME_SEED_KEYS = Array.from({ length: 60 }, (_, i) =>
    `${String(i).padStart(3, '0')}-${'w'.repeat(150)}.txt`);

// Below the content widths these columns hold, with room for a runner whose font
// metrics differ, and well above what a long first name used to collapse them to.
const MIN_META_COLUMN_PX = 50;
const MIN_MODIFIED_COLUMN_PX = 95;

// headerWidths is every <th> in DOM order: [checkbox, name, size, lastModified,
// actions].
async function fileListState(page: Page): Promise<{ headerWidths: number[]; overflowPx: number; firstRow: string }> {
    return page.evaluate(() => {
        const table = document.querySelector('app-file-list table') as HTMLElement;
        // `.p-datatable-table-container` cannot be the probe: the virtual scroller's
        // `contain: strict` seals its overflow, so it reads 0 at any table width.
        const scroller = document.querySelector('app-file-list .p-virtualscroller') as HTMLElement;
        const headers = Array.from(table.querySelectorAll('thead > tr > th'));
        return {
            headerWidths: headers.map(el => Math.round(el.getBoundingClientRect().width * 10) / 10),
            overflowPx: scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
            firstRow: (table.querySelector('tbody > tr')?.children[1]?.textContent ?? '').trim(),
        };
    });
}

const nameWidthOf = (state: { headerWidths: number[] }) => state.headerWidths[1];

// [Size, Modified], or [] where there is no two-pane listing on screen. Empty rather
// than conditional, so the shared view loop can call it without a branch in the test
// body (`playwright/no-conditional-in-test` is blocking here).
async function metaColumnWidths(page: Page): Promise<number[]> {
    return page.evaluate(() => {
        const table = document.querySelector('app-file-list table');
        if (!table) return [];
        return Array.from(table.querySelectorAll('thead > tr > th'))
            .slice(2, 4)
            .map(el => Math.round(el.getBoundingClientRect().width));
    });
}

// Both columns are declared at their content width, and content does not change with
// the pane — so a column that moved with it was re-scaled rather than re-derived.
function metaColumnFaults(before: number[], after: number[]): string[] {
    // Math.abs(width - undefined) is NaN and NaN > 2 is false, so a short `before`
    // would silence the movement half rather than fail it.
    if (after.length !== before.length) {
        return [`${before.length} column widths read before the resize, ${after.length} after`];
    }
    const labels = ['Size', 'Modified'];
    const floors = [MIN_META_COLUMN_PX, MIN_MODIFIED_COLUMN_PX];
    return after.flatMap((width, i) => [
        ...(width < floors[i] ? [`${labels[i]} ${width}px is below its ${floors[i]}px floor`] : []),
        ...(Math.abs(width - before[i]) > 2 ? [`${labels[i]} moved ${before[i]}px -> ${width}px`] : []),
    ]);
}

async function scrollFileList(page: Page, top: number): Promise<void> {
    await page.evaluate(t => {
        (document.querySelector('app-file-list .p-virtualscroller') as HTMLElement).scrollTop = t;
    }, top);
    // eslint-disable-next-line playwright/no-wait-for-timeout -- the virtual scroller re-renders on its own schedule; no event marks it settled
    await page.waitForTimeout(600);
}

// The Size and Modified cells of each view, by the view's name.
const METADATA_CELLS: Record<string, string> = {
    'tree-table': 'app-s3-explorer td.size-cell, app-s3-explorer td.date-cell',
    'two-pane': 'app-file-list [data-testid="size-cell"], app-file-list [data-testid="modified-cell"]',
};

// Every rendered Size or Modified cell whose text is wider than the cell, i.e. ellipsised.
async function truncatedMetadataCells(page: Page, selector: string): Promise<string[]> {
    return page.evaluate(cells => Array.from(document.querySelectorAll<HTMLElement>(cells))
        .filter(cell => cell.scrollWidth > cell.clientWidth)
        .map(cell => `"${cell.textContent?.trim()}" needs ${cell.scrollWidth}px of ${cell.clientWidth}px`), selector);
}

test.describe('Explorer layout (web, mocked backend)', () => {
    test.beforeEach(({ mockBackend }) => {
        mockBackend.seededKeys = SEED_KEYS;
    });

    for (const view of VIEWS) {
        // Both tests below take every reading off one open.
        //
        // The resize MUST stay last: it changes the viewport every earlier reading was
        // taken at.
        //
        // The not-toBeNull guards stay HARD while the readings are soft: everything
        // after them dereferences the value, so a soft failure there would turn one
        // clear message into a TypeError.
        test(`[${view.name}/desktop] fills its height, owns the only scrollbar, and survives the breakpoint`,
            async ({ page, openSeeded }) => {
                await page.setViewportSize(DESKTOP);
                await openView(page, view, openSeeded);

                expect.soft(await documentOverflowPx(page)).toBeLessThanOrEqual(1);

                const m = await fillMetrics(page, view);
                expect(m, 'the layout shell and the view list must both be present').not.toBeNull();
                // Deriving the height correctly means reaching the bottom of the shell,
                // not stopping short of it at some fixed size.
                expect.soft(
                    m!.gapBelowPx,
                    `the list stops ${m!.gapBelowPx.toFixed(0)}px above the bottom of .layout-main ` +
                    `(list ${m!.listHeightPx.toFixed(0)}px inside a ${m!.mainHeightPx.toFixed(0)}px shell)`,
                ).toBeLessThanOrEqual(24);
                // Guards the degenerate case the assertion above cannot see on its own:
                // a collapsed list that happens to sit near the bottom.
                expect.soft(m!.listHeightPx, 'the list must occupy most of the shell')
                    .toBeGreaterThan(m!.mainHeightPx * 0.5);

                const metaBefore = await metaColumnWidths(page);

                // Crossing 991px swaps the sidebar out and changes the container's
                // margin and padding, so any height derived from that box goes stale.
                // Two-pane must land below 991 but above 768, where it's still reachable.
                await page.setViewportSize(view.name === 'two-pane' ? { width: 800, height: 900 } : PHONE);
                await expect.poll(() => documentOverflowPx(page), {
                    timeout: 5_000,
                    message: 'the view must re-derive its height after a viewport resize',
                }).toBeLessThanOrEqual(1);

                // Two-pane only, vacuously empty for the tree-table. The declared column
                // widths are percentages of the pane they were measured in, so a resize
                // re-scales them unless they are re-derived.
                await expect.poll(async () => metaColumnFaults(metaBefore, await metaColumnWidths(page)), {
                    timeout: 5_000,
                    message: 'the listing must re-derive its column widths after a viewport resize',
                }).toEqual([]);
            });

        // "321.04 …" and "10/20/26, 6:09 P…" beside an empty half of the table.
        test(`[${view.name}/1366] shows Size and Modified whole`, async ({ page, openSeeded, mockBackend }) => {
            // A size with a full set of digits; the seeded files hold a few bytes each.
            mockBackend.seededKeys = [{ key: 'file-000.txt', size: 987_654 }, ...SEED_KEYS.slice(1)];
            await page.setViewportSize({ width: 1366, height: 768 });
            await openView(page, view, openSeeded);

            const cells = METADATA_CELLS[view.name];
            await expect(page.locator(cells).first(), 'precondition: the cells are rendered').toBeVisible();
            await expect(page.locator(cells).filter({ hasText: /987\.65 kB/ })).toHaveCount(1);
            expect(await truncatedMetadataCells(page, cells), 'Size and Modified cells cut short').toEqual([]);
        });

        test(`[${view.name}/narrow] owns the only scrollbar`,
            async ({ page, openSeeded }) => {
                await page.setViewportSize(view.narrow);
                await openView(page, view, openSeeded);

                expect.soft(await documentOverflowPx(page)).toBeLessThanOrEqual(1);

                // "No window scrollbar" is trivially satisfied by a view that collapsed
                // to a thin strip, so the height has to be read as well.
                const m = await fillMetrics(page, view);
                expect(m, 'the layout shell and the view list must both be present').not.toBeNull();
                expect.soft(
                    m!.listHeightPx,
                    `the list is ${m!.listHeightPx.toFixed(0)}px inside a ${m!.mainHeightPx.toFixed(0)}px shell`,
                ).toBeGreaterThan(m!.mainHeightPx * 0.5);
            });

    }

    // Tree-table: its action gutter is the final column and therefore sits directly
    // beside the list scrollbar.
    test('[tree-table] keeps the row actions button clear of the list scrollbar', async ({ page, openSeeded }) => {
        await page.setViewportSize(DESKTOP);
        await openView(page, TREE_TABLE, openSeeded);

        // Paired rather than derived with a ternary: `playwright/no-conditional-in-test`
        // is warn-severity and `maxWarnings: 0` makes it blocking. 3 headers = name +
        // actions + the checkbox th, which sits outside the *ngFor.
        for (const { viewport, headers } of [
            { viewport: DESKTOP, headers: 6 },
            { viewport: PHONE, headers: 3 },
        ]) {
            await page.setViewportSize(viewport);
            // Crossing 768px swaps the column set on Angular's own schedule; measuring
            // before the swap lands reads the wrong set's geometry.
            await expect(page.locator('app-s3-explorer thead th')).toHaveCount(headers);

            const geometry = await scrollbarGeometry(page);
            expect(geometry, `a scrolling list and a row menu button must both be present at ${viewport.width}px`)
                .not.toBeNull();
            expect.soft(
                geometry!.gap,
                `at ${viewport.width}px the row actions button is ${geometry!.gap.toFixed(1)}px from the ` +
                `list scrollbar (scrollbar width ${geometry!.scrollbarWidthPx}px)`,
            ).toBeGreaterThanOrEqual(MIN_CONTROL_TO_SCROLLBAR_GAP_PX);
        }
    });

    test('[tree-table] renders the row actions icon at every width, not just the default one', async ({ page, openSeeded }) => {
        // A dozen resize-and-measure cycles do not fit the file's 30s default,
        // and on a genuine failure each one also burns its readiness wait. The
        // happy path takes a few seconds; this budget only matters on red,
        // where running to the end is what produces the per-width report.
        test.setTimeout(90_000);

        await page.setViewportSize({ width: DESKTOP.width, height: KEBAB_SWEEP_HEIGHT });
        await openView(page, TREE_TABLE, openSeeded);

        // One connection, resized across the sweep, rather than a test per
        // width: the property is a pure function of the column set and the
        // available width, and reusing the open list also exercises the
        // column set being re-derived on resize.
        const readings: { width: number; iconWidthPx: number; visibleWidthPx: number }[] = [];
        for (const width of TREE_TABLE_KEBAB_WIDTHS) {
            await page.setViewportSize({ width, height: KEBAB_SWEEP_HEIGHT });
            // Crossing 768px swaps the column set, which Angular applies on its own
            // schedule. Measuring before the swap lands would read the wrong set's
            // geometry. (3 = name + actions + the checkbox th, outside the *ngFor.)
            await expect(page.locator('app-s3-explorer thead th'))
                .toHaveCount(width < 768 ? 3 : 6);

            const clipping = await settledIconClipping(page);
            readings.push({
                width,
                iconWidthPx: clipping?.iconWidthPx ?? 0,
                visibleWidthPx: clipping?.visibleWidthPx ?? 0,
            });
        }

        // Guards the vacuous pass first: an icon that never laid out is 0px
        // wide, and 0 visible pixels of nothing is a perfect score. 8px is far
        // below any real pi glyph (14px at 1rem, 21px at the tree-table's
        // 1.5rem) and far above a box that never laid out.
        expect(
            readings.filter(r => r.iconWidthPx <= 8).map(r => `${r.width}px`),
            'the kebab glyph must lay out at every width — a missing or 0px icon makes the clipping check meaningless',
        ).toEqual([]);

        // Sub-pixel rounding can shave a fraction off either edge; more than a
        // pixel means the column is genuinely too narrow for its own icon. The
        // dots sit in the middle of the glyph box, so a partial clip does not
        // degrade gracefully — it goes straight to showing nothing.
        expect(
            readings
                .filter(r => r.visibleWidthPx < r.iconWidthPx - 1)
                .map(r => `${r.width}px: only ${r.visibleWidthPx.toFixed(1)} of ${r.iconWidthPx.toFixed(1)}px visible`),
            "widths where the kebab icon is clipped by its column's clip box",
        ).toEqual([]);
    });

    test('[tree-table] resizing Date moves but never consumes the action gutter', async ({ page, openSeeded }) => {
        await page.setViewportSize(DESKTOP);
        await openView(page, TREE_TABLE, openSeeded);

        const before = await settledIconClipping(page);
        expect(before, 'precondition: the row menu icon must be measurable').not.toBeNull();
        expect(
            before!.visibleWidthPx,
            'precondition: the icon must start out fully visible',
        ).toBeGreaterThanOrEqual(before!.iconWidthPx - 1);

        const cellWidth = (selector: string) => page.evaluate((target) => {
            const cell = document.querySelector(target)?.closest('td, th');
            return cell ? cell.getBoundingClientRect().width : 0;
        }, selector);
        const actionsCellWidth = () => page.evaluate((rowMenu) => {
            const cell = document.querySelector(rowMenu)?.closest('td');
            return cell ? cell.getBoundingClientRect().width : 0;
        }, TREE_TABLE_ROW_MENU);
        const actionBefore = await actionsCellWidth();
        const dateBefore = await cellWidth(sel.explorerColumnHeader('lastModified'));

        await dragColumnResizer(page, sel.explorerColumnHeader('lastModified'), 60);
        const actionAfter = await actionsCellWidth();
        const dateAfter = await cellWidth(sel.explorerColumnHeader('lastModified'));

        expect(dateAfter, 'the Date divider must move').toBeGreaterThan(dateBefore + 40);
        expect(actionAfter, 'the action gutter must stay fixed').toBeCloseTo(actionBefore, 0);

        const after = await settledIconClipping(page);
        expect(after, 'the row menu icon must still be present after the resize').not.toBeNull();
        expect(
            after!.visibleWidthPx,
            `after resizing Date, only ${after!.visibleWidthPx.toFixed(1)}px of the ` +
            `${after!.iconWidthPx.toFixed(1)}px kebab icon survives its column's clip box`,
        ).toBeGreaterThanOrEqual(after!.iconWidthPx - 1);
    });

    test('[two-pane] holds its column widths across a scroll', async ({ page, openSeeded, mockBackend }) => {
        mockBackend.seededKeys = WIDENING_SEED_KEYS;
        await page.setViewportSize(DESKTOP);
        await openView(page, TWO_PANE, openSeeded);

        const samples = [await fileListState(page)];
        for (const top of [800, 1600]) {
            await scrollFileList(page, top);
            samples.push(await fileListState(page));
        }

        expect(
            new Set(samples.map(s => s.firstRow)).size,
            'control: scrolling must change which rows are rendered',
        ).toBe(samples.length);

        for (const sample of samples.slice(1)) {
            expect(
                sample.headerWidths
                    .map((width, i) => ({ i, width, was: samples[0].headerWidths[i] }))
                    .filter(c => Math.abs(c.width - c.was) > 1)
                    .map(c => `column ${c.i}: ${c.was}px -> ${c.width}px`),
                'columns that moved while scrolling',
            ).toEqual([]);
        }
    });

    test('[two-pane] renders compact rows and no Type column', async ({ page, openSeeded }) => {
        await page.setViewportSize(DESKTOP);
        await openView(page, TWO_PANE, openSeeded);

        await expect.soft(page.locator(sel.feColumnHeader('extension'))).toHaveCount(0);

        const rowHeight = await page.locator('app-file-list tbody.p-datatable-tbody > tr')
            .first().evaluate(el => el.getBoundingClientRect().height);
        // 37px was the reported density.
        expect.soft(rowHeight, `rows are ${rowHeight.toFixed(1)}px`).toBeLessThanOrEqual(32);
        // A collapsed row would satisfy the ceiling on its own.
        expect.soft(rowHeight, `rows are ${rowHeight.toFixed(1)}px`).toBeGreaterThan(20);
    });

    test('[two-pane] keeps the metadata columns usable when the first rows carry long names', async ({ page, openSeeded, mockBackend }) => {
        mockBackend.seededKeys = LONG_NAME_SEED_KEYS;
        await page.setViewportSize(DESKTOP);
        await openView(page, TWO_PANE, openSeeded);

        const state = await fileListState(page);
        const [sizePx, modifiedPx] = state.headerWidths.slice(2, 4);

        expect(
            state.firstRow.length,
            'control: the measured window must actually hold a long name',
        ).toBeGreaterThan(100);

        expect(
            state.overflowPx,
            `a long name pushed the table ${state.overflowPx}px past its pane`,
        ).toBeLessThanOrEqual(1);

        expect(
            modifiedPx,
            `Modified collapsed to ${modifiedPx}px beside a long name (Size ${sizePx}px)`,
        ).toBeGreaterThanOrEqual(MIN_MODIFIED_COLUMN_PX);
        expect(
            sizePx,
            `Size ${sizePx}px collapsed beside a long name`,
        ).toBeGreaterThanOrEqual(MIN_META_COLUMN_PX);
    });

    test('[two-pane] lets the user drag a column divider', async ({ page, openSeeded }) => {
        await page.setViewportSize(DESKTOP);
        await openView(page, TWO_PANE, openSeeded);

        await expect(
            page.locator('app-file-list .p-datatable-column-resizer'),
            'Name, Size and Modified must each carry a resize handle',
        ).toHaveCount(3);

        const dateHeader = page.locator(sel.feColumnHeader('lastModified'));
        const actionHeader = page.locator('[data-testid="file-list-actions"]');
        const dateBefore = (await dateHeader.boundingBox())!.width;
        const actionBefore = (await actionHeader.boundingBox())!.width;
        await dragColumnResizer(page, sel.feColumnHeader('lastModified'), 40);
        const dateAfter = (await dateHeader.boundingBox())!.width;
        const actionAfter = (await actionHeader.boundingBox())!.width;

        expect(dateAfter, 'the Modified divider must move').toBeGreaterThan(dateBefore + 25);
        expect(actionAfter, 'the reserved action gutter must not be resized').toBeCloseTo(actionBefore, 0);

        const before = await fileListState(page);
        await dragColumnResizer(page, sel.feColumnHeader('name'), -60);
        const after = await fileListState(page);

        expect(
            nameWidthOf(after),
            'dragging the name divider left must narrow the name column',
        ).toBeLessThan(nameWidthOf(before) - 1);
        expect(
            after.overflowPx,
            'shrinking a column must not push the table wider than its pane',
        ).toBeLessThanOrEqual(1);

        // PrimeNG rewrites every column from integer offsetWidths on each drag, so
        // repeated drags are where width drift would surface as overflow.
        for (const dx of [30, -30, 30, -30]) {
            await dragColumnResizer(page, sel.feColumnHeader('name'), dx);
        }
        expect(
            (await fileListState(page)).overflowPx,
            'repeated drags must not accumulate into horizontal overflow',
        ).toBeLessThanOrEqual(1);
    });

    // Incidental to PrimeNG's DOM: `.p-datatable-column-resize-indicator` tracks the cursor with no
    // `pointer-events: none`, so mouseup lands on it, not the <th>. Adding it would sort.
    test('[two-pane] a resize drag does not re-sort the list', async ({ page, openSeeded }) => {
        await page.setViewportSize(DESKTOP);
        await openView(page, TWO_PANE, openSeeded);

        const nameHeader = page.locator(sel.feColumnHeader('name'));
        const before = await fileListState(page);

        await dragColumnResizer(page, sel.feColumnHeader('name'), -40);

        const after = await fileListState(page);
        expect(
            nameWidthOf(after),
            'control: the drag must have moved the column, or it missed the handle',
        ).toBeLessThan(nameWidthOf(before) - 1);
        await expect(nameHeader, 'a resize drag must not sort the column it resized')
            .toHaveAttribute('aria-sort', 'none');
    });
});

// The suite above seeds files at the bucket root, so the two-pane folder tree
// only ever holds a handful of nodes and never overflows its pane. A tree taller
// than the pane is a separate case: the pane has to scroll itself rather than
// let the page grow.
const DEEP_FOLDER_KEYS = Array.from({ length: 45 }, (_, i) => `folder-${String(i).padStart(2, '0')}/file.txt`);

test.describe('Two-pane folder tree that overflows its pane', () => {
    test.beforeEach(({ mockBackend }) => {
        mockBackend.seededKeys = DEEP_FOLDER_KEYS;
    });

    test('scrolls the folder pane itself instead of the window', async ({ page, openSeeded }) => {
        await page.setViewportSize(DESKTOP);
        await openView(page, TWO_PANE, openSeeded);
        await expect(page.locator(sel.feFolderTree)).toBeVisible();
        // The tree renders its nodes asynchronously after the listing arrives. It draws only
        // the rows that fit, so this waits for a screenful rather than for all 45.
        await expect.poll(
            () => page.locator('app-folder-tree .p-tree-node').count(),
            { timeout: 10_000 },
        ).toBeGreaterThan(10);

        const m = await page.evaluate(() => {
            const doc = document.scrollingElement as HTMLElement;
            const host = document.querySelector('app-folder-tree') as HTMLElement;
            // The tree's virtual scroller is what scrolls; its spacer holds every row's height.
            const tree = host.querySelector('.p-virtualscroller') as HTMLElement;
            const treeRect = host.getBoundingClientRect();
            const main = document.querySelector('.layout-main')!.getBoundingClientRect();
            return {
                docOverflow: doc.scrollHeight - doc.clientHeight,
                // scrollHeight is the content; when the pane is unconstrained it
                // simply equals clientHeight, which is why the two cannot be
                // compared to each other to detect the defect.
                treeContentPx: tree.scrollHeight,
                treeBoxPx: treeRect.height,
                // Measured against the viewport, NOT .layout-main: the shell is
                // itself inflated by this bug, so using it as the reference is
                // circular and reports room that does not exist.
                availablePx: window.innerHeight - treeRect.top,
                shellHeightPx: main.height,
                treeScrolls: tree.scrollHeight > tree.clientHeight + 1,
                treeBottomBelowViewportPx: treeRect.bottom - window.innerHeight,
            };
        });

        // Precondition: there is genuinely more tree than there is room for.
        expect(
            m.treeContentPx,
            `tree content ${m.treeContentPx}px vs ${m.availablePx.toFixed(0)}px of room — seed more folders`,
        ).toBeGreaterThan(m.availablePx + 1);

        // The pane must stay inside the viewport...
        expect(
            m.treeBottomBelowViewportPx,
            `the folder pane is ${m.treeBoxPx.toFixed(0)}px tall and runs ` +
            `${m.treeBottomBelowViewportPx.toFixed(0)}px past the bottom of the viewport ` +
            `(shell grew to ${m.shellHeightPx.toFixed(0)}px)`,
        ).toBeLessThanOrEqual(1);

        // ...and absorb the excess itself...
        expect(m.treeScrolls, 'the folder pane must be the thing that scrolls').toBe(true);

        // ...so the window never has to.
        expect(
            m.docOverflow,
            `the window scrolls by ${m.docOverflow}px instead of the folder pane`,
        ).toBeLessThanOrEqual(1);
    });
});
