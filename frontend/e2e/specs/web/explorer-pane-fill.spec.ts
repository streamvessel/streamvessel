import type { Page } from '@playwright/test';
import { MOCK_BUCKET, MOCK_CONNECTION, test, expect } from '../../fixtures/web';

const PANE_BORDER = '[data-testid="pane-gutter"]';
const TREE_BORDER = '.fe-splitter > .p-splitter-gutter';
const NAME_DIVIDER = '[data-testid="file-list-sort-name"] .p-datatable-column-resizer';

test.use({ viewport: { width: 1920, height: 800 }, explorerView: 'explorer' });

/** The first folder tree's width, and every gap: beside each table, beside each list, after the last pane. */
const measure = (page: Page) => page.locator('.explorer-panes').evaluate(row => {
    const panes = Array.from(row.querySelectorAll('app-explorer-pane'));
    const right = (el: Element) => el.getBoundingClientRect().right;
    return {
        tree: row.querySelector('.fe-splitter > .p-splitterpanel')!.getBoundingClientRect().width,
        gaps: [
            ...panes.map(pane => {
                const table = pane.querySelector('app-file-list table')!;
                return Math.abs(table.parentElement!.clientWidth - table.getBoundingClientRect().width);
            }),
            ...panes.map(pane => right(pane) - right(pane.querySelector('app-file-list')!)),
            right(row) - right(panes[panes.length - 1]),
        ],
    };
});

const expectNoGap = (page: Page, after: string) =>
    expect.poll(async () => Math.max(...(await measure(page)).gaps), `a gap after ${after}`).toBeLessThan(2);

async function drag(page: Page, selector: string, dx: number): Promise<void> {
    const box = (await page.locator(selector).first().boundingBox())!;
    const x = box.x + box.width / 2;
    // Level with the rows, which a tree border's drag must not pick up instead.
    const y = box.y + Math.min(box.height / 2, 50);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 8 });
    await page.mouse.up();
}

test.beforeEach(async ({ page, mockBackend }) => {
    const c = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'test' });
    mockBackend.seedBucketKeys(c.connectionId!, MOCK_BUCKET, ['docs/a.txt', 'b.txt', 'c.txt', 'd.txt']);
    await page.goto(`/s3-explorer/${c.connectionId}`);
    await expect(page.locator('app-file-list').getByText('b.txt')).toBeVisible({ timeout: 15_000 });
    await page.locator('[data-testid="add-pane"]').click();
    await expect(page.locator('app-file-list').getByText('b.txt')).toHaveCount(2);
});

// A list held to its columns fitted its pane until a border moved.
test('no gap opens whichever border moves, or when a pane closes', async ({ page }) => {
    await expectNoGap(page, 'adding a pane');
    for (const [selector, dx] of [[PANE_BORDER, 200], [PANE_BORDER, -300], [TREE_BORDER, -100],
        [TREE_BORDER, 60], [NAME_DIVIDER, -80], [NAME_DIVIDER, 40], [PANE_BORDER, 200]] as const) {
        await drag(page, selector, dx);
        await expectNoGap(page, `moving ${selector} by ${dx}`);
    }
    await page.locator('[data-testid="pane-close"]').first().click();
    await expect(page.locator('app-explorer-pane')).toHaveCount(1);
    await expectNoGap(page, 'closing a pane');
});

test('the folder tree border stays where it is released, shut included', async ({ page }) => {
    const { tree } = await measure(page);
    await drag(page, TREE_BORDER, -100);
    // It followed the pointer after the release, once the browser had taken the drag for a row's.
    await page.mouse.move(5, 5);
    await expect.poll(async () => Math.abs((await measure(page)).tree - (tree - 100))).toBeLessThan(12);

    await drag(page, TREE_BORDER, -tree);
    await expect.poll(async () => (await measure(page)).tree).toBeLessThan(1);
    await page.reload();
    await expect(page.locator('app-file-list').getByText('b.txt')).toHaveCount(2, { timeout: 15_000 });
    expect((await measure(page)).tree, 'still shut after a reload').toBeLessThan(1);
});
