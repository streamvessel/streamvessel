import { type Page } from '@playwright/test';
import { test, expect } from '../../fixtures/web';
import { DESKTOP_VIEWPORT } from '../../fixtures/constants';
import { VIEWS, openViewAt, type View } from '../../helpers/explorer-views';
import type { WebOpenSeeded } from '../../fixtures/web';

// A folder first, then enough files to overflow every viewport below. The folder
// matters: its row carries no date, so if row heights were not uniform it would be
// a different height from the file rows — and it is what the measurement sees.
const FOLDER_CHILD = 'a-folder/inside.txt';
const SEED_KEYS = [FOLDER_CHILD, ...Array.from({ length: 60 }, (_, i) => `f-${String(i).padStart(3, '0')}.txt`)];
const FIRST = 'f-000.txt';
const LAST = 'f-059.txt';

// All ≥768px: below that a fresh open starts on the tree-table, so the two-pane
// rows would need the view activated after a wide open first. Two entries, not
// three: the overhang is measured against clientHeight, so it is height-driven,
// and 820x640 exercises the one width-driven mechanism — a horizontal scrollbar
// eating scroller height — harder than 1000x720 would.
const VIEWPORTS = [DESKTOP_VIEWPORT, { width: 820, height: 640 }];

/**
 * How far the row's bottom sits past the scroller's visible bottom — ≤0 when the
 * row is fully reachable. `clientHeight`, not the border-box bottom: the latter
 * includes a horizontal scrollbar gutter the row would be hidden under.
 */
async function rowOverhangPx(page: Page, view: View, name: string): Promise<number> {
    return page.evaluate(({ host, cell }) => {
        const scroller = document.querySelector(`${host} .p-virtualscroller`);
        const row = document.querySelector(cell)?.closest('tr');
        if (!scroller || !row) return Number.NaN;
        const s = scroller.getBoundingClientRect();
        return Math.round(row.getBoundingClientRect().bottom - (s.top + scroller.clientHeight));
    }, { host: view.host, cell: view.nameCell(name) });
}

/**
 * Scroll to the end until the last row is fully inside the scroller, re-scrolling
 * on every attempt. Two reasons it must be a poll rather than one jump and one
 * assertion: before the fix the tree view's scrollHeight grew as it was scrolled,
 * so the end receded; and after a viewport change the pane is still settling, so
 * the first reading is taken against a height that is about to change. A genuine
 * regression never converges — the overhang stays positive until the timeout.
 */
async function expectLastRowReachable(page: Page, view: View, message: string): Promise<void> {
    await expect.poll(async () => {
        await page.evaluate(h => {
            const s = document.querySelector(`${h} .p-virtualscroller`) as HTMLElement;
            s.scrollTop = s.scrollHeight;
        }, view.host);
        return rowOverhangPx(page, view, LAST);
    }, { timeout: 15_000, message }).toBeLessThanOrEqual(0);
}

const open = (page: Page, openSeeded: WebOpenSeeded, view: View, viewport = DESKTOP_VIEWPORT) =>
    openViewAt(page, openSeeded, view, viewport, view.nameCell(FIRST));

test.describe('Explorer: the last row is reachable (web, mocked backend)', () => {
    test.beforeEach(({ mockBackend }) => {
        mockBackend.seededKeys = SEED_KEYS;
    });

    for (const view of VIEWS) {
        for (const viewport of VIEWPORTS) {
            test(`[${view.name}/${viewport.width}x${viewport.height}] scrolling to the end reveals the last row whole`, async ({ page, openSeeded }) => {
                await open(page, openSeeded, view, viewport);

                await expectLastRowReachable(page, view,
                    'the last row must not extend past the bottom of the scroller');
                await expect(page.locator(view.nameCell(LAST))).toHaveCount(1);
            });
        }

        // Resizing above 768px crosses no breakpoint and reloads no listing, so
        // nothing re-measures. It only stays correct because rows are one height
        // at every width.
        test(`[${view.name}] the last row survives a resize that reloads nothing`, async ({ page, openSeeded }) => {
            await open(page, openSeeded, view, DESKTOP_VIEWPORT);
            await expectLastRowReachable(page, view, 'precondition: reachable before the resize');

            await page.setViewportSize({ width: 1000, height: 720 });

            await expectLastRowReachable(page, view,
                'the last row must still be reachable after the window is resized');
        });
    }
});
