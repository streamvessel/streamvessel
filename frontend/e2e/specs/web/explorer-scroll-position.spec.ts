import { type Page } from '@playwright/test';
import { test, expect } from '../../fixtures/web';
import { DESKTOP_VIEWPORT } from '../../fixtures/constants';
import { sel } from '../../helpers/selectors';
import { VIEWS, openViewAt } from '../../helpers/explorer-views';

const SEED_KEYS = [
    ...Array.from({ length: 40 }, (_, i) => `dir-${String(i).padStart(3, '0')}/inside.txt`),
    ...Array.from({ length: 40 }, (_, i) => `file-${String(i).padStart(3, '0')}.txt`),
];
const TARGET_INDEX = 20;
const TARGET = `dir-${String(TARGET_INDEX).padStart(3, '0')}`;

async function settle(page: Page): Promise<void> {
    // eslint-disable-next-line playwright/no-wait-for-timeout -- bounded wait to prove absence
    await page.waitForTimeout(300);
}

// A height change (status strip, resize) used to reset the two-pane list to the top.
test.describe('Explorer: the list keeps its scroll position (web, mocked backend)', () => {
    test.beforeEach(({ mockBackend }) => {
        mockBackend.seededKeys = SEED_KEYS;
    });

    for (const view of VIEWS) {
        test(`[${view.name}] a selection, a copy and a resize keep the scroll`, async ({ page, openSeeded }) => {
            await openViewAt(page, openSeeded, view, DESKTOP_VIEWPORT, view.nameCell('dir-000'));
            const scroller = page.locator(`${view.host} .p-virtualscroller`);
            const scrollTop = () => scroller.evaluate(el => el.scrollTop);
            const scrollBack = (to: number) => scroller.evaluate((el, t) => { el.scrollTop = t; }, to);

            const top = await scroller.evaluate((el, index) => {
                const row = el.querySelector('tbody tr') as HTMLElement;
                el.scrollTop = index * row.offsetHeight - el.clientHeight / 2;
                return el.scrollTop;
            }, TARGET_INDEX);
            const cell = page.locator(view.nameCell(TARGET));
            await expect(cell, 'precondition: the folder is rendered after the scroll').toBeVisible();
            expect(top, 'precondition: the list is scrolled').toBeGreaterThan(0);

            await cell.click();

            await expect(page.locator(sel.selectionCountChip),
                'precondition: the click selected the row, bringing up the status strip').toHaveText('1 selected');
            await settle(page);
            expect.soft(await scrollTop(), 'the list must stay where it was scrolled').toBe(top);

            await scrollBack(top);
            await page.keyboard.press('ControlOrMeta+c');

            await expect(page.locator(sel.clipboardStrip),
                'precondition: the copy brought up the clipboard strip').toBeVisible();
            await settle(page);
            expect.soft(await scrollTop(), 'the list must stay where it was scrolled after a copy').toBe(top);

            await scrollBack(top);
            await page.setViewportSize({ width: DESKTOP_VIEWPORT.width, height: DESKTOP_VIEWPORT.height - 40 });

            await settle(page);
            expect.soft(await scrollTop(), 'the list must stay where it was scrolled after a resize').toBe(top);
        });
    }
});
