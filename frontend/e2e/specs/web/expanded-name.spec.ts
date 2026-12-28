import { type Page } from '@playwright/test';
import { test, expect } from '../../fixtures/web';
import { DESKTOP_VIEWPORT } from '../../fixtures/constants';
import type { WebOpenSeeded } from '../../fixtures/web';
import { sel } from '../../helpers/selectors';
import { VIEWS, openViewAt, type Viewport } from '../../helpers/explorer-views';

// 1012 characters — the pathological end of what S3 permits (1024 bytes): far too long for
// one line at any width, so the expanded name has to wrap and still stay on screen.
// Trailing spaces are legal in an S3 key and are what `white-space: normal` renders away,
// so the fixture carries them.
const LONG = `mmm-long-${'n'.repeat(1000)}.txt  `;
const SHORT = 'aaa-short.txt';
// Deliberately few, and LONG last. Every row then renders without scrolling, so
// nothing here depends on the virtual scroller settling a row into its clip box —
// which it cannot reliably do. The short viewports below are what put the last
// row near the bottom, where the expanded name has to be lifted to stay on screen.
const FILLER = Array.from({ length: 6 }, (_, i) => `bbb-filler-${String(i)}.txt`);
const SEED_KEYS = [SHORT, ...FILLER, LONG];

const VIEWPORTS: Viewport[] = [
    DESKTOP_VIEWPORT,
    { width: 1024, height: 768 },
    { width: 1000, height: 720 },
    { width: 820, height: 640 },
];

type Reading = {
    viewport: { width: number; height: number };
    cell: { x: number; y: number };
    box: { x: number; y: number; width: number; height: number };
};

const describeReading = (r: Reading) =>
    `${r.viewport.width}x${r.viewport.height}: name ${r.box.width.toFixed(0)}x${r.box.height.toFixed(0)} ` +
    `at (${r.box.x.toFixed(0)}, ${r.box.y.toFixed(0)}), cell at (${r.cell.x.toFixed(0)}, ${r.cell.y.toFixed(0)})`;

async function hover(page: Page, selector: string): Promise<void> {
    // Chromium does not re-fire mouseenter on an unchanged target, and a copy left over
    // from an earlier hover would make the locator match twice.
    await page.mouse.move(0, 0);
    await expect(page.locator(sel.expandedName)).toHaveCount(0);
    await page.locator(selector).hover();
}

test.describe('Cut-off name expanded in place (web, mocked backend)', () => {
    test.beforeEach(({ mockBackend }) => {
        mockBackend.seededKeys = SEED_KEYS;
    });

    for (const view of VIEWS) {
        // Sized before the list is built, never resized under it: a resize re-derives
        // the scroller's item size and resets its scroll position.
        const open = (page: Page, openSeeded: WebOpenSeeded, viewport = DESKTOP_VIEWPORT) =>
            openViewAt(page, openSeeded, view, viewport, view.nameCell(SHORT));

        // Fits-then-cut in one pass. Order matters: hover() asserts no copy is left over
        // before each hover, so proving absence for SHORT first also gives the LONG hover
        // a clean starting state.
        test(`[${view.name}] shows the whole name, in place, only when it is cut`, async ({ page, openSeeded }) => {
            await open(page, openSeeded);

            await hover(page, view.nameCell(SHORT));
            // Shown on mouseenter with no delay, so a fitting name has had its chance.
            await expect(page.locator(sel.expandedName)).toHaveCount(0);

            await hover(page, view.nameCell(LONG));

            const shown = page.locator(sel.expandedName);
            await expect(shown).toBeVisible();
            // textContent, not toHaveText: the latter normalises whitespace, so it
            // cannot see the trailing spaces this fixture exists to prove.
            expect.soft(await shown.evaluate(el => el.textContent)).toBe(LONG);
            expect.soft(await shown.evaluate(el => getComputedStyle(el).whiteSpace)).toBe('pre-wrap');
            // For the eye only: the cell beside it still holds the name for a screen reader.
            await expect.soft(shown).toHaveAttribute('aria-hidden', 'true');
            // In place: it starts where the cut label starts.
            const cell = (await page.locator(view.nameCell(LONG)).boundingBox())!;
            const box = (await shown.boundingBox())!;
            expect.soft(box.x).toBeCloseTo(cell.x, 0);

            await page.mouse.move(0, 0);
            await expect(shown).toHaveCount(0);
        });

        for (const viewport of VIEWPORTS) {
            test(`[${view.name}/${viewport.width}x${viewport.height}] keeps the expanded name on screen near the bottom`, async ({ page, openSeeded }) => {
                await open(page, openSeeded, viewport);

                await hover(page, view.nameCell(LONG));
                const shown = page.locator(sel.expandedName);
                await expect(shown).toBeVisible();

                // After the hover, never before: hover() runs its own
                // scrollRectIntoViewIfNeeded, so a box read earlier is not the box
                // the copy was placed against.
                const reading: Reading = {
                    viewport,
                    cell: (await page.locator(view.nameCell(LONG)).boundingBox())!,
                    box: (await shown.boundingBox())!,
                };
                const at = describeReading(reading);

                // Without this the row could be at the top and the test would prove nothing.
                expect(reading.cell.y, `control: the row must sit in the lower half of the viewport — ${at}`)
                    .toBeGreaterThan(viewport.height / 2);
                expect(reading.box.y, `must not run off the top — ${at}`).toBeGreaterThanOrEqual(0);
                expect(reading.box.x, `must not run off the left — ${at}`).toBeGreaterThanOrEqual(0);
                expect(reading.box.y + reading.box.height, `must not run off the bottom — ${at}`)
                    .toBeLessThanOrEqual(viewport.height);
                expect(reading.box.x + reading.box.width, `must not run off the right — ${at}`)
                    .toBeLessThanOrEqual(viewport.width);
            });
        }
    }
});
